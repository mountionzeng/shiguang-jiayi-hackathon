/**
 * 极小的二维码编码器：只做字节模式 + 纠错等级 M，版本 1–10。
 *
 * 为什么自己写：小程序分包不跑 npm 构建（仓库里没有 miniprogram_npm），
 * 引第三方二维码包在真机上会直接缺模块。而网页邀请链接换成二维码是必须的，
 * 所以把「能算出模块矩阵」这件事收在一个自包含、可单测的文件里。
 *
 * 覆盖范围按需要取：网页邀请链接约 140 字节，纠错 M 下版本 8 可容纳 154 字节。
 * 超出范围一律抛错，绝不悄悄降级成扫不出来的图。
 *
 * 规格来源：ISO/IEC 18004。掩码、格式信息、分块交织都按标准实现，
 * 并与独立参考实现逐模块比对过（见 tests/web-invite-qrcode.test.ts）。
 */

/** 每个版本的纠错码/分块结构：[ecPerBlock, g1Blocks, g1DataWords, g2Blocks, g2DataWords] */
type BlockSpec = readonly [number, number, number, number, number];
const BLOCKS: Record<number, { M: BlockSpec }> = {
  1: { M: [10, 1, 16, 0, 0] },
  2: { M: [16, 1, 28, 0, 0] },
  3: { M: [26, 1, 44, 0, 0] },
  4: { M: [18, 2, 32, 0, 0] },
  5: { M: [24, 2, 43, 0, 0] },
  6: { M: [16, 4, 27, 0, 0] },
  7: { M: [18, 4, 31, 0, 0] },
  8: { M: [22, 2, 38, 2, 39] },
  9: { M: [22, 3, 36, 2, 37] },
  10: { M: [26, 4, 43, 1, 44] },
};
/** 版本 1–10 的总码字数（含纠错码）。 */
const TOTAL_WORDS = [0, 26, 44, 70, 100, 134, 172, 196, 242, 292, 346];
/** 对齐图形中心坐标；版本 1 没有对齐图形。 */
const ALIGNMENT: Record<number, number[]> = {
  1: [], 2: [6, 18], 3: [6, 22], 4: [6, 26], 5: [6, 30],
  6: [6, 34], 7: [6, 22, 38], 8: [6, 24, 42], 9: [6, 26, 46], 10: [6, 28, 50],
};
/** 纠错等级 M 的格式信息指示位。 */
const ECC_INDICATOR = 0b00;
const MAX_VERSION = 10;

/* ---------- GF(256)，本原多项式 0x11d ---------- */
const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);
for (let i = 0, x = 1; i < 255; i++) {
  EXP[i] = x;
  LOG[x] = i;
  x <<= 1;
  if (x & 0x100) x ^= 0x11d;
}
for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];

function multiply(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return EXP[LOG[a] + LOG[b]];
}

/**
 * 生成多项式 (x - a^0)(x - a^1)...(x - a^(degree-1))。
 * 系数按「最高次在前」存放，首项恒为 1；这一步的顺序写反，
 * 后面用长除法求余就会拿一个首项不是 1 的多项式去除，纠错码全错。
 */
function generator(degree: number): number[] {
  let poly = [1];
  for (let i = 0; i < degree; i++) {
    const next = new Array<number>(poly.length + 1).fill(0);
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];                       // 乘以 x：次数 +1，位置前移一格
      next[j + 1] ^= multiply(poly[j], EXP[i]); // 乘以 a^i：次数不变，位置后移一格
    }
    poly = next;
  }
  return poly;
}

/** 系统化 RS 编码：返回 degree 个纠错码字。 */
function ecCodewords(data: readonly number[], degree: number): number[] {
  const divisors = generator(degree);
  const remainder = new Array<number>(data.length + degree).fill(0);
  for (let i = 0; i < data.length; i++) remainder[i] = data[i];
  for (let i = 0; i < data.length; i++) {
    const factor = remainder[i];
    if (factor === 0) continue;
    for (let j = 0; j < divisors.length; j++)
      remainder[i + j] ^= multiply(divisors[j], factor);
  }
  return remainder.slice(data.length);
}

/* ---------- 数据段 ---------- */
/** 该版本在纠错等级 M 下的数据容量（字节），不含模式指示与字符计数。 */
function capacityBytes(version: number): number {
  const [, g1, d1, g2, d2] = BLOCKS[version].M;
  return g1 * d1 + g2 * d2;
}

/** 版本 1–9 的字符计数用 8 位，10–26 用 16 位。 */
function charCountBits(version: number): number {
  return version <= 9 ? 8 : 16;
}

/**
 * 这段字节能不能装进该版本。
 * 注意要把 4 位模式指示 + 字符计数一起算进去，只比字节数会挑到装不下的小版本，
 * 生成出来就是扫不出来的图。
 */
function fitsInVersion(byteLength: number, version: number): boolean {
  const capacityBits = capacityBytes(version) * 8;
  return 4 + charCountBits(version) + byteLength * 8 <= capacityBits;
}

/** 字节模式：4 位模式指示 + 字符计数（版本 1–9 用 8 位）+ 数据 + 终止符 + 填充。 */
function dataCodewords(bytes: number[], version: number): number[] {
  const bits: number[] = [];
  const push = (value: number, length: number) => {
    for (let i = length - 1; i >= 0; i--) bits.push((value >>> i) & 1);
  };
  push(0b0100, 4);
  push(bytes.length, charCountBits(version));
  for (const byte of bytes) push(byte, 8);
  const capacityBits = capacityBytes(version) * 8;
  for (let i = 0; i < 4 && bits.length < capacityBits; i++) bits.push(0);
  while (bits.length % 8 !== 0) bits.push(0);
  const words: number[] = [];
  for (let i = 0; i < bits.length; i += 8) {
    let value = 0;
    for (let j = 0; j < 8; j++) value = (value << 1) | bits[i + j];
    words.push(value);
  }
  // 标准填充字节 0xEC / 0x11 交替，直到填满容量。
  for (let i = 0; words.length < capacityBytes(version); i++) words.push(i % 2 === 0 ? 0xec : 0x11);
  return words;
}

/** 按标准分块、各自算纠错码，再交织成最终码字序列。 */
function interleave(words: readonly number[], version: number): number[] {
  const [ecLen, g1, d1, g2, d2] = BLOCKS[version].M;
  const blocks: { data: number[]; ec: number[] }[] = [];
  let offset = 0;
  for (let i = 0; i < g1; i++) {
    const data = words.slice(offset, offset + d1);
    offset += d1;
    blocks.push({ data, ec: ecCodewords(data, ecLen) });
  }
  for (let i = 0; i < g2; i++) {
    const data = words.slice(offset, offset + d2);
    offset += d2;
    blocks.push({ data, ec: ecCodewords(data, ecLen) });
  }
  const out: number[] = [];
  const widest = Math.max(d1, d2);
  for (let i = 0; i < widest; i++)
    for (const block of blocks) if (i < block.data.length) out.push(block.data[i]);
  for (let i = 0; i < ecLen; i++) for (const block of blocks) out.push(block.ec[i]);
  return out;
}

/* ---------- 矩阵 ---------- */
type Grid = { modules: boolean[][]; reserved: boolean[][] };

function buildGrid(version: number): Grid {
  const size = version * 4 + 17;
  const modules = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));
  const reserved = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));
  const set = (row: number, col: number, dark: boolean) => {
    if (row < 0 || col < 0 || row >= size || col >= size) return;
    modules[row][col] = dark;
    reserved[row][col] = true;
  };
  // 三个定位图形 + 分隔带
  for (const [baseRow, baseCol] of [[0, 0], [0, size - 7], [size - 7, 0]] as const) {
    for (let r = -1; r <= 7; r++) {
      for (let c = -1; c <= 7; c++) {
        const inside = r >= 0 && r <= 6 && c >= 0 && c <= 6;
        const ring = r === 0 || r === 6 || c === 0 || c === 6;
        const core = r >= 2 && r <= 4 && c >= 2 && c <= 4;
        set(baseRow + r, baseCol + c, inside && (ring || core));
      }
    }
  }
  // 定时图形
  for (let i = 8; i < size - 8; i++) {
    set(6, i, i % 2 === 0);
    set(i, 6, i % 2 === 0);
  }
  // 对齐图形（跳过与定位图形重叠的角）
  const centers = ALIGNMENT[version];
  for (const row of centers) {
    for (const col of centers) {
      const nearFinder =
        (row <= 8 && col <= 8) || (row <= 8 && col >= size - 9) || (row >= size - 9 && col <= 8);
      if (nearFinder) continue;
      for (let r = -2; r <= 2; r++)
        for (let c = -2; c <= 2; c++)
          set(row + r, col + c, Math.max(Math.abs(r), Math.abs(c)) !== 1);
    }
  }
  // 固定的深色模块
  set(size - 8, 8, true);
  // 预留格式信息与版本信息
  for (let i = 0; i <= 8; i++) {
    if (i !== 6) { set(8, i, false); set(i, 8, false); }
  }
  for (let i = 0; i < 8; i++) { set(8, size - 1 - i, false); set(size - 1 - i, 8, false); }
  set(8, size - 8, false);
  if (version >= 7) {
    for (let i = 0; i < 6; i++)
      for (let j = 0; j < 3; j++) {
        set(size - 11 + j, i, false);
        set(i, size - 11 + j, false);
      }
  }
  return { modules, reserved };
}

/** 数据按标准之字形从右下往左上填，跳过定时图形整列。 */
function placeData(grid: Grid, codewords: readonly number[], version: number): void {
  const size = version * 4 + 17;
  const bits: number[] = [];
  for (const word of codewords) for (let i = 7; i >= 0; i--) bits.push((word >>> i) & 1);
  // 剩余位（remainder bits）：版本 2–6 为 7，其余为 0。多出来的位补 0。
  const remainderBits = version >= 2 && version <= 6 ? 7 : 0;
  for (let i = 0; i < remainderBits; i++) bits.push(0);
  let index = 0;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let step = 0; step < size; step++) {
      const upward = ((right + 1) & 2) === 0;
      const row = upward ? size - 1 - step : step;
      for (const col of [right, right - 1]) {
        if (grid.reserved[row][col]) continue;
        grid.modules[row][col] = index < bits.length && bits[index] === 1;
        index++;
      }
    }
  }
}

function maskAt(mask: number, row: number, col: number): boolean {
  switch (mask) {
    case 0: return (row + col) % 2 === 0;
    case 1: return row % 2 === 0;
    case 2: return col % 3 === 0;
    case 3: return (row + col) % 3 === 0;
    case 4: return (Math.floor(row / 2) + Math.floor(col / 3)) % 2 === 0;
    case 5: return ((row * col) % 2) + ((row * col) % 3) === 0;
    case 6: return (((row * col) % 2) + ((row * col) % 3)) % 2 === 0;
    default: return (((row + col) % 2) + ((row * col) % 3)) % 2 === 0;
  }
}

const bitLength = (value: number): number => {
  let bits = 0;
  for (let v = value; v; v >>>= 1) bits++;
  return bits;
};

/** BCH 余数：data 左移 degree 位后除以 generator（generator 自带最高次项）。 */
function bchRemainder(data: number, generator: number, degree: number): number {
  let remainder = data << degree;
  for (let i = bitLength(remainder) - 1; i >= degree; i--)
    if (remainder & (1 << i)) remainder ^= generator << (i - degree);
  return remainder;
}

/** 15 位格式信息（纠错等级 + 掩码号），按标准异或 0x5412。 */
function formatBits(mask: number): number {
  const data = (ECC_INDICATOR << 3) | mask;
  return ((data << 10) | bchRemainder(data, 0x537, 10)) ^ 0x5412;
}

/** 18 位版本信息（仅版本 ≥ 7）。 */
function versionBits(version: number): number {
  return (version << 12) | bchRemainder(version, 0x1f25, 12);
}

function applyFormat(grid: Grid, mask: number): void {
  const size = grid.modules.length;
  const bits = formatBits(mask);
  // 位序按标准的 0..14 走（bit0 是低位）。两份副本分别落在
  // 「第 8 列竖排」和「第 8 行横排」上，跳过定时图形所在的第 6 个位置。
  // 这里的位置表和位序一旦写反，码面看起来正常但任何扫码器都读不出内容。
  for (let i = 0; i < 15; i++) {
    const dark = ((bits >>> i) & 1) === 1;
    const row = i < 6 ? i : i < 8 ? i + 1 : size - 15 + i;
    grid.modules[row][8] = dark;
    const col = i < 8 ? size - i - 1 : i === 8 ? 7 : 14 - i;
    grid.modules[8][col] = dark;
  }
  // 固定的深色模块，最后落定、不参与掩码。
  grid.modules[size - 8][8] = true;
}

function applyVersion(grid: Grid, version: number): void {
  if (version < 7) return;
  const size = grid.modules.length;
  const bits = versionBits(version);
  for (let i = 0; i < 18; i++) {
    const dark = ((bits >>> i) & 1) === 1;
    const row = Math.floor(i / 3), col = i % 3;
    grid.modules[size - 11 + col][row] = dark;
    grid.modules[row][size - 11 + col] = dark;
  }
}

/** 四条罚分规则，取分最低的掩码。 */
function penalty(grid: Grid): number {
  const size = grid.modules.length;
  const m = grid.modules;
  let score = 0;
  const runs = (line: boolean[]) => {
    let total = 0, run = 1;
    for (let i = 1; i < line.length; i++) {
      if (line[i] === line[i - 1]) run++;
      else { if (run >= 5) total += 3 + (run - 5); run = 1; }
    }
    if (run >= 5) total += 3 + (run - 5);
    return total;
  };
  for (let i = 0; i < size; i++) {
    score += runs(m[i]);
    score += runs(m.map(row => row[i]));
  }
  for (let r = 0; r < size - 1; r++)
    for (let c = 0; c < size - 1; c++) {
      const v = m[r][c];
      if (v === m[r][c + 1] && v === m[r + 1][c] && v === m[r + 1][c + 1]) score += 3;
    }
  const pattern = [true, false, true, true, true, false, true, false, false, false, false];
  const reversed = [...pattern].reverse();
  const matches = (line: boolean[], at: number, target: boolean[]) => {
    for (let i = 0; i < 11; i++) if (line[at + i] !== target[i]) return false;
    return true;
  };
  for (let i = 0; i < size; i++) {
    const row = m[i], col = m.map(line => line[i]);
    for (let at = 0; at + 11 <= size; at++) {
      if (matches(row, at, pattern) || matches(row, at, reversed)) score += 40;
      if (matches(col, at, pattern) || matches(col, at, reversed)) score += 40;
    }
  }
  let dark = 0;
  for (const row of m) for (const value of row) if (value) dark++;
  const total = size * size;
  score += Math.floor(Math.abs((dark * 100) / total - 50) / 5) * 10;
  return score;
}

export type QrMatrix = { size: number; version: number; mask: number; modules: boolean[][] };

/** 本编码器能编出的最长字节数（版本 10、纠错 M、去掉 12 位头之后）。 */
export const MAX_QR_TEXT_BYTES = Math.floor((capacityBytes(MAX_VERSION) * 8 - 4 - charCountBits(MAX_VERSION)) / 8);

/**
 * 把一段文本编成二维码模块矩阵（1 = 深色）。
 * 文本必须是字节模式能量出来的内容；超出本编码器覆盖范围时抛错。
 *
 * forcedMask 仅给测试用：固定掩码后可以跟标准实现的输出逐模块对齐，
 * 正常调用不传，此时按罚分挑最省眼的一个掩码。
 */
export function encodeQr(text: string, forcedMask?: number): QrMatrix {
  if (typeof text !== 'string' || !text) throw new Error('二维码内容不能为空。');
  // 小程序运行时不一定提供 TextEncoder。按 UTF-8 字节计量和编码，复用同一份结果。
  const encoded = encodeURIComponent(text).replace(/%([0-9A-F]{2})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
  const bytes = Array.from(encoded, char => char.charCodeAt(0));
  const byteLength = bytes.length;
  let version = 0;
  for (let candidate = 1; candidate <= MAX_VERSION; candidate++) {
    if (fitsInVersion(byteLength, candidate)) { version = candidate; break; }
  }
  if (!version)
    throw new Error('这段内容太长，暂时生成不了二维码，请改用复制链接。');
  const words = interleave(dataCodewords(bytes, version), version);
  const base = buildGrid(version);
  placeData(base, words, version);
  const draw = (mask: number): Grid => {
    const candidate: Grid = {
      modules: base.modules.map(row => [...row]),
      reserved: base.reserved,
    };
    for (let r = 0; r < candidate.modules.length; r++)
      for (let c = 0; c < candidate.modules.length; c++)
        if (!candidate.reserved[r][c] && maskAt(mask, r, c)) candidate.modules[r][c] = !candidate.modules[r][c];
    applyFormat(candidate, mask);
    applyVersion(candidate, version);
    return candidate;
  };
  if (typeof forcedMask === 'number') {
    if (!Number.isInteger(forcedMask) || forcedMask < 0 || forcedMask > 7) throw new Error('掩码号必须是 0–7。');
    const grid = draw(forcedMask);
    return { size: grid.modules.length, version, mask: forcedMask, modules: grid.modules };
  }
  let best: Grid | undefined, bestMask = 0, bestScore = Infinity;
  for (let mask = 0; mask < 8; mask++) {
    const candidate = draw(mask);
    const score = penalty(candidate);
    if (score < bestScore) { bestScore = score; best = candidate; bestMask = mask; }
  }
  if (!best) throw new Error('二维码生成失败，请稍后重试。');
  return { size: best.modules.length, version, mask: bestMask, modules: best.modules };
}

/** 把矩阵画成可写文件的 1 位 PNG；小程序里再用 base64 落盘。 */
export function encodeQrPng(text: string, scale = 6, quietZone = 4): Uint8Array {
  const { size, modules } = encodeQr(text);
  const side = (size + quietZone * 2) * scale;
  const rows = Array.from({ length: side }, () => new Uint8Array(side));
  for (let y = 0; y < side; y++) {
    const moduleRow = Math.floor(y / scale) - quietZone;
    for (let x = 0; x < side; x++) {
      const moduleCol = Math.floor(x / scale) - quietZone;
      const dark = moduleRow >= 0 && moduleCol >= 0 && moduleRow < size && moduleCol < size &&
        modules[moduleRow][moduleCol];
      rows[y][x] = dark ? 0 : 255;
    }
  }
  return encodeGrayscalePng(rows);
}

/* ---------- 最小 PNG 封装（灰度 8 位，无外部依赖） ---------- */
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const byte of bytes) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function adler32(bytes: Uint8Array): number {
  let a = 1, b = 0;
  for (const byte of bytes) { a = (a + byte) % 65521; b = (b + a) % 65521; }
  return ((b << 16) | a) >>> 0;
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  const crcInput = new Uint8Array(4 + data.length);
  crcInput.set(out.subarray(4, 8 + data.length));
  view.setUint32(8 + data.length, crc32(crcInput));
  return out;
}

/** 灰度 PNG：每行前加滤波字节 0，整体用 zlib 的「存储块」打包，避免引入压缩库。 */
function encodeGrayscalePng(rows: Uint8Array[]): Uint8Array {
  const height = rows.length, width = rows[0]?.length ?? 0;
  const raw = new Uint8Array((width + 1) * height);
  rows.forEach((row, y) => {
    raw[y * (width + 1)] = 0;
    raw.set(row, y * (width + 1) + 1);
  });
  // zlib 头 + 存储块（每块最多 65535 字节）+ 校验和
  const blocks: Uint8Array[] = [new Uint8Array([0x78, 0x01])];
  for (let offset = 0; offset < raw.length; offset += 65535) {
    const slice = raw.subarray(offset, Math.min(offset + 65535, raw.length));
    const header = new Uint8Array(5);
    const last = offset + 65535 >= raw.length ? 1 : 0;
    header[0] = last;
    header[1] = slice.length & 0xff;
    header[2] = (slice.length >>> 8) & 0xff;
    header[3] = ~slice.length & 0xff;
    header[4] = (~slice.length >>> 8) & 0xff;
    blocks.push(header, slice);
  }
  const checksum = new Uint8Array(4);
  new DataView(checksum.buffer).setUint32(0, adler32(raw));
  blocks.push(checksum);
  const zlib = concat(blocks);

  const ihdr = new Uint8Array(13);
  const ihdrView = new DataView(ihdr.buffer);
  ihdrView.setUint32(0, width);
  ihdrView.setUint32(4, height);
  ihdr[8] = 8;   // 位深
  ihdr[9] = 0;   // 颜色类型：灰度
  return concat([
    new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr), chunk('IDAT', zlib), chunk('IEND', new Uint8Array(0)),
  ]);
}

function concat(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) { out.set(part, offset); offset += part.length; }
  return out;
}
