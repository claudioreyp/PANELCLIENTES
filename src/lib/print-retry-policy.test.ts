import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { isAutomaticPrintFresh, PrintPolicyError, PrintRetryPolicy, PRINT_RETRY_CUTOVER, type AutomaticPrintJob } from "./print-retry-policy";

function locks() {
  const queues = new Map<string, Promise<unknown>>();
  return { request: (key: string, _options: unknown, run: () => Promise<unknown>) => {
    const task = (queues.get(key) ?? Promise.resolve()).then(run);
    queues.set(key, task.catch(() => {}));
    return task;
  } } as unknown as Pick<LockManager, "request">;
}
const jobTimestamp = new Date(PRINT_RETRY_CUTOVER + 1).toISOString();
const fresh = (): AutomaticPrintJob => ({
  id: "one", order_id: 12, created_at: jobTimestamp, startedAt: jobTimestamp, status: "pending", retryable: false,
});
const signal = () => new AbortController().signal;
beforeEach(() => {
  localStorage.clear();
  vi.useFakeTimers();
  vi.setSystemTime(PRINT_RETRY_CUTOVER + 10);
});
afterEach(() => { vi.useRealTimers(); });

it("persists initial plus one safe retry, with a one-second delay and no daily reset", async () => {
  let now = PRINT_RETRY_CUTOVER + 10;
  const lock = locks(), first = new PrintRetryPolicy(2, 7, localStorage, lock, () => now);
  const send = vi.fn(async () => ({ outcome: "not_sent" as const }));
  expect(await first.attempt(fresh(), signal(), send)).toMatchObject({ attempted: true });
  expect(await first.attempt(fresh(), signal(), send)).toEqual({ attempted: false });
  now += 1000;
  const next = new PrintRetryPolicy(2, 7, localStorage, lock, () => now);
  expect(await next.attempt(fresh(), signal(), send)).toMatchObject({ attempted: true });
  now += 86400000;
  expect(await next.attempt(fresh(), signal(), send)).toEqual({ attempted: false });
  expect(send.mock.calls).toEqual([[false], [true]]);
  expect(next.retries()).toEqual([]);
});

it.each([undefined, "invalid", new Date(PRINT_RETRY_CUTOVER - 3 * 86400000).toISOString(), new Date(PRINT_RETRY_CUTOVER + 86400000).toISOString()])("keeps missing, invalid, expired or future source %s manual", async startedAt => {
  const policy = new PrintRetryPolicy(2, 7, localStorage, locks());
  const send = vi.fn(async () => ({ outcome: "not_sent" as const }));
  expect(policy.canAttempt({ ...fresh(), startedAt })).toBe(false);
  expect(await policy.attempt({ ...fresh(), startedAt }, signal(), send)).toEqual({ attempted: false });
  expect(send).not.toHaveBeenCalled();
  expect(policy.retries()).toEqual([]);
});

it("expires at exactly two minutes and does not schedule a retry at the deadline", async () => {
  const job = fresh();
  const start = Date.parse(jobTimestamp);
  let now = start + 119_000;
  const policy = new PrintRetryPolicy(2, 7, localStorage, locks(), () => now);
  const send = vi.fn(async () => ({ outcome: "not_sent" as const }));
  await policy.attempt(job, signal(), send);
  expect(policy.retries()).toEqual([]);
  expect(isAutomaticPrintFresh(job.startedAt, start + 119_999)).toBe(true);
  now = start + 120_000;
  expect(await policy.attempt(job, signal(), send)).toEqual({ attempted: false });
  expect(send).toHaveBeenCalledTimes(1);
});

it("ignores a retained retry from three days ago, including entries written before expiration was stored", async () => {
  const policy = new PrintRetryPolicy(2, 7, localStorage, locks());
  const job = fresh();
  const send = vi.fn(async () => ({ outcome: "not_sent" as const }));
  await policy.attempt(job, signal(), send);
  const retryAt = Date.now() + 1000;
  localStorage.setItem("impulsa.print-retry.v1:2:7:legacy", JSON.stringify({
    orderId: 12, attempts: 1, limit: 2, outcome: "not_sent", retryAt,
  }));
  expect(policy.retries()).toHaveLength(2);
  vi.setSystemTime(Date.now() + 3 * 86400000);
  expect(policy.retries()).toEqual([]);
  expect(policy.canAttempt({ ...job, id: "legacy" })).toBe(false);
  expect(await policy.attempt(job, signal(), send)).toEqual({ attempted: false });
  expect(send).toHaveBeenCalledTimes(1);
});

it("serializes competing tabs and never retries an uncertain send", async () => {
  const lock = locks(), a = new PrintRetryPolicy(2, 7, localStorage, lock), b = new PrintRetryPolicy(2, 7, localStorage, lock);
  const send = vi.fn(async () => ({ outcome: "unknown" as const }));
  await Promise.all([a.attempt(fresh(), signal(), send), b.attempt(fresh(), signal(), send)]);
  expect(send).toHaveBeenCalledTimes(1);
  expect(a.retries()).toEqual([]);
});

it("keeps dismissal through the retry without canceling it, and separates new documents and scopes", async () => {
  let now = PRINT_RETRY_CUTOVER + 10;
  const lock = locks(), policy = new PrintRetryPolicy(2, 7, localStorage, lock, () => now);
  const send = vi.fn(async () => ({ outcome: "not_sent" as const }));
  await policy.attempt(fresh(), signal(), send);
  await policy.dismiss(["one"], signal());
  now += 1000;
  await policy.attempt(fresh(), signal(), send);
  expect(send).toHaveBeenCalledTimes(2);
  expect(policy.isDismissed(["one"])).toBe(true);
  expect(policy.canAttempt({ ...fresh(), id: "new-addition" })).toBe(true);
  expect(new PrintRetryPolicy(9, 7, localStorage, lock).canAttempt(fresh())).toBe(true);
  expect(new PrintRetryPolicy(2, 8, localStorage, lock).canAttempt(fresh())).toBe(true);
});

it("excludes known manual copies and untracked failed jobs", () => {
  const policy = new PrintRetryPolicy(2, 7, localStorage, locks());
  policy.markManual("one", 12);
  expect(policy.canAttempt(fresh())).toBe(false);
  expect(policy.canAttempt({ ...fresh(), id: "old-failed", status: "failed", retryable: true })).toBe(false);
});

it("requires durable reservation and cross-tab coordination before touching QZ", async () => {
  const send = vi.fn(async () => ({ outcome: "printed" as const }));
  await expect(new PrintRetryPolicy(2, 7, localStorage, undefined).attempt(fresh(), signal(), send)).rejects.toBeInstanceOf(PrintPolicyError);
  const broken = { getItem: () => null, setItem: () => { throw new Error("full"); } } as unknown as Storage;
  await expect(new PrintRetryPolicy(2, 7, broken, locks()).attempt(fresh(), signal(), send)).rejects.toBeInstanceOf(PrintPolicyError);
  expect(send).not.toHaveBeenCalled();
});
