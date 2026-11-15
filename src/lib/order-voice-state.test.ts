import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { VoiceLedger, VoiceLedgerError, type VoiceClaim } from "./order-voice-state";

function locks() {
  const queues = new Map<string, Promise<unknown>>();
  return { request: (key: string, _options: unknown, run: () => unknown) => {
    const task = (queues.get(key) ?? Promise.resolve()).then(run);
    queues.set(key, task.catch(() => {}));
    return task;
  } } as unknown as Pick<LockManager, "request">;
}

const scope = { businessId: 2, branchId: 7 };
const storageKey = "impulsa.order-voice.v1:2:7";
let sequence = 0;
const attemptId = () => `attempt-${++sequence}`;
function ledger(lock = locks()) {
  return new VoiceLedger(scope, { storage: localStorage, locks: lock, createAttemptId: attemptId });
}
async function enabled(store = ledger()) {
  await store.initialize([], []); await store.setEnabled(true); return store;
}
async function claim(store: VoiceLedger, key = "evidence:1") {
  const result = await store.claim([key]); expect(result).not.toBeNull(); return result!;
}

beforeEach(() => { localStorage.clear(); sequence = 0; });

describe("voice ledger durable event claims", () => {
  it("starts silent without changing any other POS persistence", () => {
    localStorage.setItem("impulsa.print-retry.v1:2:7:job", "untouched");
    expect(ledger().read()).toEqual({ version: 1, initialized: false, enabled: false, mutedOrderIds: [], events: {} });
    expect(localStorage.length).toBe(1);
    expect(localStorage.getItem("impulsa.print-retry.v1:2:7:job")).toBe("untouched");
  });

  it("initializes the first complete snapshot once and preserves it through reloads", async () => {
    const lock = locks(), first = ledger(lock), second = ledger(lock);
    await first.setEnabled(true);
    await first.initialize([12, 12, 13], ["order:12", "evidence:20", "evidence:20"]);
    const initial = first.read();
    expect(initial).toMatchObject({ initialized: true, enabled: true, mutedOrderIds: [12, 13], events: {
      "order:12": { state: "baseline" }, "evidence:20": { state: "baseline" },
    } });
    expect(await second.initialize([999], ["evidence:999"])).toEqual(initial);
    expect(second.read()).toEqual(initial);
  });

  it("serializes first initialization from competing tabs", async () => {
    const lock = locks(), a = ledger(lock), b = ledger(lock);
    const [first, second] = await Promise.all([a.initialize([1], ["evidence:1"]), b.initialize([2], ["evidence:2"])]);
    expect(first).toEqual(second); expect(b.read().mutedOrderIds).toEqual([1]);
    expect(b.read().events).toEqual({ "evidence:1": { state: "baseline" } });
  });

  it("cannot claim before initialization or while disabled", async () => {
    const store = ledger();
    await store.setEnabled(true); expect(await store.claim(["order:1"])).toBeNull();
    await store.initialize([], []); await store.setEnabled(false);
    expect(await store.claim(["order:1"])).toBeNull(); expect(store.read().events).toEqual({});
  });

  it("excludes old orders and baseline evidence but reserves each new capture independently", async () => {
    const store = ledger();
    await store.initialize([12], ["evidence:20"]); await store.setEnabled(true);
    const result = await store.claim(["order:12", "evidence:20", "order:13", "evidence:21", "evidence:22", "evidence:21"]);
    expect(result).toEqual({ attemptId: "attempt-1", keys: ["order:13", "evidence:21", "evidence:22"] });
    expect(JSON.parse(localStorage.getItem(storageKey)!)).toMatchObject({ events: {
      "evidence:21": { state: "attempting", attemptId: "attempt-1" },
      "evidence:22": { state: "attempting", attemptId: "attempt-1" },
    } });
  });

  it("grants a shared event only once across parallel tabs and batches", async () => {
    const lock = locks(), a = await enabled(ledger(lock)), b = ledger(lock);
    const results = await Promise.all([a.claim(["order:14", "evidence:23"]), b.claim(["evidence:23", "evidence:24"])]);
    const allKeys = results.flatMap(value => value?.keys ?? []);
    expect(allKeys.sort()).toEqual(["evidence:23", "evidence:24", "order:14"]);
    expect(allKeys.filter(value => value === "evidence:23")).toHaveLength(1);
  });

  it("releases storage locks before playback and does not block unrelated new events", async () => {
    const lock = locks(), first = await enabled(ledger(lock)), second = ledger(lock);
    const unfinished = await claim(first, "evidence:30");
    expect(await second.claim(["evidence:31"])).toEqual({ attemptId: "attempt-2", keys: ["evidence:31"] });
    expect(await second.claim(unfinished.keys)).toBeNull();
  });

  it("finishes played once and refuses later contradictory outcomes", async () => {
    const store = await enabled(), reserved = await claim(store);
    await store.finish(reserved, "played"); await store.finish(reserved, "unknown");
    expect(store.read().events["evidence:1"]).toEqual({ state: "played", attemptId: reserved.attemptId });
    expect(await store.claim(reserved.keys)).toBeNull();
  });

  it("lets a definitely blocked attempt retry with a new token, ignoring the old completion", async () => {
    const store = await enabled(), old = await claim(store);
    await store.finish(old, "blocked");
    const current = await claim(store);
    expect(current.attemptId).not.toBe(old.attemptId);
    await store.finish(old, "played");
    expect(store.read().events["evidence:1"]).toEqual({ state: "attempting", attemptId: current.attemptId });
    await store.finish(current, "played"); expect(await store.claim(current.keys)).toBeNull();
  });

  it("does not steal an uncertain or crashed attempt after a reload or elapsed days", async () => {
    const lock = locks(), original = await enabled(ledger(lock));
    const unknown = await claim(original, "evidence:50"); await original.finish(unknown, "unknown");
    await claim(original, "evidence:51");
    const next = ledger(lock);
    expect(await next.claim(["evidence:50", "evidence:51"])).toBeNull();
    vi.spyOn(Date, "now").mockReturnValue(100 * 86400000);
    try { expect(await next.claim(["evidence:50", "evidence:51"])).toBeNull(); }
    finally { vi.restoreAllMocks(); }
  });

  it("persists per-resume summary IDs separately from individual events", async () => {
    const store = await enabled();
    const first = await claim(store, "summary:resume-1"); await store.finish(first, "played");
    expect(await store.claim(["summary:resume-1"])).toBeNull();
    expect(await store.claim(["summary:resume-2"])).toMatchObject({ keys: ["summary:resume-2"] });
  });

  it("keeps preference and completion independent, including a disable during an attempt", async () => {
    const store = await enabled(), reserved = await claim(store);
    await store.setEnabled(false); await store.finish(reserved, "unknown");
    const state = ledger().read();
    expect(state.enabled).toBe(false); expect(state.events["evidence:1"].state).toBe("unknown");
    await store.setEnabled(true); expect(await store.claim(reserved.keys)).toBeNull();
  });

  it("separates restaurants and branches without persisting a user identity or customer data", async () => {
    const lock = locks(), first = await enabled(ledger(lock));
    await claim(first);
    for (const target of [{ businessId: 3, branchId: 7 }, { businessId: 2, branchId: 8 }]) {
      const store = await enabled(new VoiceLedger(target, { storage: localStorage, locks: lock, createAttemptId: attemptId }));
      expect(await store.claim(["evidence:1"])).not.toBeNull();
    }
    expect(Object.keys(first.read()).sort()).toEqual(["enabled", "events", "initialized", "mutedOrderIds", "version"]);
    expect(localStorage.length).toBe(3);
  });

  it("returns detached snapshots that cannot change persistent authority", async () => {
    const store = await enabled();
    const snapshot = store.read(); snapshot.events["evidence:1"] = { state: "played", attemptId: "fake" }; snapshot.enabled = false;
    expect(await store.claim(["evidence:1"])).not.toBeNull();
  });

  it("only finishes matching claimed keys and makes an unknown claim a no-op", async () => {
    const store = await enabled(), actual = await claim(store);
    await store.finish({ attemptId: "other-attempt", keys: actual.keys }, "played");
    await store.finish({ ...actual, keys: ["evidence:999"] }, "played");
    expect(store.read().events).toEqual({ "evidence:1": { state: "attempting", attemptId: actual.attemptId } });
  });

  it("refuses missing locks or an unavailable lock service without granting authority", async () => {
    const noLocks = new VoiceLedger(scope, { storage: localStorage, locks: undefined });
    await expect(noLocks.initialize([], [])).rejects.toBeInstanceOf(VoiceLedgerError);
    const broken = { request: () => Promise.reject(new Error("unavailable")) } as unknown as Pick<LockManager, "request">;
    await expect(ledger(broken).initialize([], [])).rejects.toBeInstanceOf(VoiceLedgerError);
    expect(localStorage.length).toBe(0);
  });

  it.each(["read", "write", "discard"])("fails closed if storage fails to %s", async failure => {
    const store = await enabled();
    const badStorage = {
      getItem: (key: string) => { if (failure === "read") throw new Error("denied"); return localStorage.getItem(key); },
      setItem: (key: string, value: string) => { if (failure === "write") throw new Error("full"); if (failure !== "discard") localStorage.setItem(key, value); },
    };
    const broken = new VoiceLedger(scope, { storage: badStorage, locks: locks(), createAttemptId: attemptId });
    await expect(broken.claim(["evidence:1"])).rejects.toBeInstanceOf(VoiceLedgerError);
    expect(store.read().events).toEqual({});
  });

  it("leaves an uncertain reservation if completion cannot be persisted", async () => {
    const store = await enabled(), reserved = await claim(store);
    const broken = new VoiceLedger(scope, { storage: { getItem: key => localStorage.getItem(key), setItem: () => { throw new Error("quota"); } }, locks: locks() });
    await expect(broken.finish(reserved, "played")).rejects.toBeInstanceOf(VoiceLedgerError);
    expect(await store.claim(reserved.keys)).toBeNull(); expect(store.read().events["evidence:1"].state).toBe("attempting");
  });

  it.each(["not-json", "null", JSON.stringify({ version: 2 }), JSON.stringify({ version: 1, initialized: true, enabled: true, mutedOrderIds: [], events: { "evidence:1": { state: "attempting" } } }),
    JSON.stringify({ version: 1, initialized: true, enabled: true, mutedOrderIds: [], events: {}, customer: "forbidden" })])("does not replace malformed state with an empty ledger: %s", async raw => {
    localStorage.setItem(storageKey, raw); const store = ledger();
    expect(() => store.read()).toThrow(VoiceLedgerError);
    await expect(store.initialize([], [])).rejects.toBeInstanceOf(VoiceLedgerError);
    expect(localStorage.getItem(storageKey)).toBe(raw);
  });

  it.each(["order:0", "order:01", "order:9007199254740992", "evidence:-1", "__proto__", "phone:51999999999", "summary:customer@example.test"])("rejects an invalid or non-identifier event key: %s", async key => {
    const store = await enabled();
    await expect(store.claim([key])).rejects.toBeInstanceOf(VoiceLedgerError);
    expect(store.read().events).toEqual({});
  });

  it("rejects malformed scope, muted IDs, outcomes and claims", async () => {
    expect(() => new VoiceLedger({ businessId: -1, branchId: 7 })).toThrow(VoiceLedgerError);
    expect(() => new VoiceLedger({ businessId: 2, branchId: NaN })).toThrow(VoiceLedgerError);
    const store = await enabled();
    await expect(store.initialize([0], [])).rejects.toBeInstanceOf(VoiceLedgerError);
    await expect(store.finish({ attemptId: "", keys: [] }, "played")).rejects.toBeInstanceOf(VoiceLedgerError);
    await expect(store.finish({ attemptId: "valid", keys: [] }, "other" as "played")).rejects.toBeInstanceOf(VoiceLedgerError);
    await expect(store.finish(null as unknown as VoiceClaim, "played")).rejects.toBeInstanceOf(VoiceLedgerError);
  });
});

describe("bundled Spanish voice assets", () => {
  it.each(["new-order", "new-evidence", "pending-summary"])("contains valid bounded-duration PCM speech: %s", name => {
    const bytes = readFileSync(resolve(process.cwd(), `public/sounds/${name}.wav`));
    expect(bytes.subarray(0, 4).toString()).toBe("RIFF"); expect(bytes.subarray(8, 12).toString()).toBe("WAVE");
    expect(bytes.readUInt32LE(4) + 8).toBe(bytes.length);
    let format = 0, channels = 0, sampleRate = 0, bytesPerSecond = 0, bits = 0, dataBytes = 0;
    for (let offset = 12; offset + 8 <= bytes.length;) {
      const chunk = bytes.subarray(offset, offset + 4).toString(), size = bytes.readUInt32LE(offset + 4), start = offset + 8;
      expect(start + size).toBeLessThanOrEqual(bytes.length);
      if (chunk === "fmt ") { format = bytes.readUInt16LE(start); channels = bytes.readUInt16LE(start + 2); sampleRate = bytes.readUInt32LE(start + 4); bytesPerSecond = bytes.readUInt32LE(start + 8); bits = bytes.readUInt16LE(start + 14); }
      if (chunk === "data") dataBytes += size;
      offset = start + size + size % 2;
    }
    expect({ format, channels, sampleRate, bits }).toEqual({ format: 1, channels: 1, sampleRate: 22050, bits: 16 });
    expect(dataBytes / bytesPerSecond).toBeGreaterThan(0.5); expect(dataBytes / bytesPerSecond).toBeLessThan(6);
    expect(dataBytes).toBeGreaterThan(22050);
  });
});
