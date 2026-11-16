/** Stable for one user action. Retries of that same payload must reuse it. */
export function newComputeRequestId(now = Date.now(), random = Math.random): string {
  const suffix = random().toString(36).slice(2, 12).padEnd(8, "0");
  return `cmp-${now.toString(36)}-${suffix}`.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 80);
}

type OpenOperation = { id: string; state: "open" | "unknown" };
const openOperations = new Map<string, OpenOperation>();

function isUnknownOutcome(error: unknown): boolean {
  const record = error && typeof error === "object" ? error as { code?: unknown; message?: unknown; billingState?: { phase?: unknown } } : {};
  const code = String(record.code || "");
  const message = String(record.message || "");
  const phase = record.billingState && String(record.billingState.phase || "");
  return phase === "unknown" || code === "SUBMISSION_UNKNOWN" || code === "COMPUTE_REPLAY" || code === "SCENE_BILLING_UNKNOWN" || code === "VISION_BILLING_UNKNOWN" || message.includes("尚未确认") || message.includes("请勿重复发起");
}

export function computeOperationId(actionKey: string, options: { retry?: boolean; lastError?: unknown } = {}): string {
  const key = String(actionKey || "").trim();
  const existing = openOperations.get(key);
  if (options.retry && existing) return existing.id;
  if (existing && existing.state === "unknown") return existing.id;
  const id = newComputeRequestId();
  openOperations.set(key, { id, state: "open" });
  return id;
}

export function noteComputeOperationOutcome(actionKey: string, error?: unknown): void {
  const key = String(actionKey || "").trim();
  const existing = openOperations.get(key);
  if (!existing) return;
  if (error && isUnknownOutcome(error)) {
    existing.state = "unknown";
    return;
  }
  openOperations.delete(key);
}

export async function withComputeRequest<T>(actionKey: string, fn: (computeRequestId: string) => Promise<T>): Promise<T> {
  const computeRequestId = computeOperationId(actionKey);
  try {
    const result = await fn(computeRequestId);
    noteComputeOperationOutcome(actionKey);
    return result;
  } catch (error) {
    noteComputeOperationOutcome(actionKey, error);
    throw error;
  }
}
