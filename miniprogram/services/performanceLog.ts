type Operation = 'room.request' | 'story.request' | 'story.save' | 'memory.save' | 'memory.moderate' | 'memory.source-write' | 'memory.record-write' | 'memory.invalidate' | 'room.load' | 'room.cloud' | 'room.identity' | 'room.state' | 'story.shelf'
  | 'ai.memory-connection' | 'ai.interview' | 'ai.daily-question' | 'ai.organize' | 'ai.biography' | 'image.submit' | 'image.status' | 'image.list' | 'image.other'
  | 'book.export-preview' | 'book.export-material' | 'book.export-render' | 'book.send-display' | 'book.image-download'
  | 'invite.prepare' | 'invite.capabilities' | 'invite.create' | 'invite.qrcode' | 'book.history' | 'book.field-history' | 'book.revision' | 'book.people'
  | 'book.refresh' | 'book.identity' | 'book.photos' | 'book.images' | 'book.cover-cache' | 'book.cover-render';

export interface PerformanceMetrics {
  route?: 'local' | 'cloud' | 'identity' | 'story-service' | 'client-fallback';
  fallback?: 'legacy-response' | 'service-unavailable';
  clientPageReads?: number;
  members?: number;
  memories?: number;
  revisions?: number;
  stories?: number;
  responseBytes?: number;
  responseAnalysisMs?: number;
  serverDurationMs?: number;
  serverLoadMs?: number;
  serverIdentityMs?: number;
  serverAuthorizeMs?: number;
}

/** Count the UTF-8 size of a JSON response without retaining or logging its contents. */
export function jsonUtf8ByteLength(value: unknown): number | undefined {
  try {
    const json = JSON.stringify(value);
    if (json === undefined) return undefined;

    let bytes = 0;
    for (let index = 0; index < json.length; index += 1) {
      const code = json.charCodeAt(index);
      if (code <= 0x7f) bytes += 1;
      else if (code <= 0x7ff) bytes += 2;
      else if (code >= 0xd800 && code <= 0xdbff && index + 1 < json.length) {
        const next = json.charCodeAt(index + 1);
        if (next >= 0xdc00 && next <= 0xdfff) {
          bytes += 4;
          index += 1;
        } else {
          bytes += 3;
        }
      } else {
        bytes += 3;
      }
    }
    return bytes;
  } catch {
    // Diagnostics must never turn an otherwise valid cloud response into a page failure.
    return undefined;
  }
}

/** Fixed metadata only: never log account IDs, memory text, fingerprints or errors. */
export function startPerformanceMeasure(operation: Operation) {
  const startedAt = Date.now();
  let page = '';
  try {
    const pages = typeof getCurrentPages === 'function' ? getCurrentPages() : [];
    const route = pages[pages.length - 1]?.route;
    if (route && /^[a-zA-Z0-9_/-]{1,100}$/.test(route)) page = route;
  } catch { /* Diagnostics cannot prevent a load. */ }
  return (outcome: 'ok' | 'error', metrics: PerformanceMetrics = {}) => {
    try {
      if (typeof wx === 'undefined' || typeof wx.getRealtimeLogManager !== 'function') return;
      const detail = {
        operation, page, outcome, durationMs: Math.max(0, Date.now() - startedAt), ...metrics,
      };
      console.info('[performance]', detail);
      wx.getRealtimeLogManager().info('[performance]', detail);
    } catch { /* Diagnostics cannot change the result or error of a load. */ }
  };
}

export async function measurePerformance<T>(operation: Operation, work: () => Promise<T>): Promise<T> {
  const finish = startPerformanceMeasure(operation);
  let outcome: 'ok' | 'error' = 'error';
  try {
    const value = await work();
    outcome = 'ok';
    return value;
  } finally {
    finish(outcome);
  }
}

/** Whitelist numeric diagnostics; never copy arbitrary server response fields to logs. */
export function cloudPerformanceMetrics(value: unknown): PerformanceMetrics {
  const timing = value as {serverDurationMs?: unknown; phases?: Record<string, unknown>} | undefined;
  const duration = (input: unknown): number | undefined => typeof input === 'number' && Number.isFinite(input) && input >= 0 && input <= 3600000 ? input : undefined;
  const before = duration(timing?.phases?.['state.authorize.before']);
  const after = duration(timing?.phases?.['state.authorize.after']);
  return {
    serverDurationMs: duration(timing?.serverDurationMs),
    serverLoadMs: duration(timing?.phases?.['state.load']),
    serverIdentityMs: duration(timing?.phases?.['state.identity']),
    serverAuthorizeMs: before === undefined && after === undefined ? undefined : (before || 0) + (after || 0),
  };
}
