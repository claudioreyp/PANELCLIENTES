import { afterEach, describe, expect, it, vi } from "vitest";
import { OrderVoiceController } from "./order-voice-controller";
import { OrderVoicePlayer } from "./order-voice-player";
import { VoiceLedger } from "./order-voice-state";
import type { VoiceCandidate } from "./order-voice-data";

function deferred() {
  let resolve!: () => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<void>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
const settle = async () => { for (let n = 0; n < 30; n++) await Promise.resolve(); };

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers(); localStorage.clear(); });

describe("independent voice race regressions", () => {
  it("recovers from a stalled snapshot and ignores its result after the deadline", async () => {
    vi.useFakeTimers();
    const scope = { businessId: 71, branchId: 72 };
    const locks = { request: (_name: string, _options: unknown, run: () => unknown) => Promise.resolve().then(run) } as unknown as Pick<LockManager, "request">;
    const ledger = new VoiceLedger(scope, { locks });
    await ledger.initialize([], []);
    await ledger.setEnabled(true);
    const player = new OrderVoicePlayer();
    const play = vi.spyOn(player, "play").mockImplementation(() => ({ started: Promise.resolve(), finished: Promise.resolve() }));
    let release!: (value: VoiceCandidate[]) => void;
    const stalled = new Promise<VoiceCandidate[]>(resolve => { release = resolve; });
    const pending = vi.fn().mockImplementationOnce(() => stalled).mockResolvedValue([]);
    const publish = vi.fn();
    const controller = new OrderVoiceController(scope, publish, {
      ledger, player, pending,
      baseline: vi.fn().mockResolvedValue({ mutedOrderIds: [], pending: [] }),
      event: vi.fn().mockResolvedValue([]),
    });
    controller.start();
    await vi.advanceTimersByTimeAsync(30_001);
    expect(publish).toHaveBeenLastCalledWith(expect.objectContaining({ syncing: false, error: expect.stringContaining("tardó demasiado") }));
    await controller.refresh(true);
    expect(pending).toHaveBeenCalledTimes(2);
    expect(publish).toHaveBeenLastCalledWith(expect.objectContaining({ syncing: false, error: null }));
    const calls = publish.mock.calls.length;
    release([{ key: "order:1", orderId: 1, kind: "order", timestamp: "2026-11-15T20:00:00Z" }]);
    await settle();
    expect(publish).toHaveBeenCalledTimes(calls);
    expect(play).not.toHaveBeenCalled();
    expect(ledger.read().events).toEqual({});
    controller.stop();
  });

  it("preserves one recovery summary when resume arrives during an ordinary snapshot", async () => {
    const scope = { businessId: 81, branchId: 82 };
    const locks = { request: (_name: string, _options: unknown, run: () => unknown) => Promise.resolve().then(run) } as unknown as Pick<LockManager, "request">;
    const ledger = new VoiceLedger(scope, { locks });
    await ledger.initialize([], []);
    await ledger.setEnabled(true);
    const player = new OrderVoicePlayer();
    const play = vi.spyOn(player, "play").mockImplementation(() => ({ started: Promise.resolve(), finished: Promise.resolve() }));
    const pending = vi.fn().mockResolvedValue([]);
    const controller = new OrderVoiceController(scope, () => {}, {
      ledger, player, pending,
      baseline: vi.fn().mockResolvedValue({ mutedOrderIds: [], pending: [] }),
      event: vi.fn().mockResolvedValue([]),
    });
    controller.start();
    await settle();
    const candidates: VoiceCandidate[] = [
      { key: "order:2", orderId: 2, kind: "order", timestamp: "2026-11-15T20:00:00Z" },
      { key: "order:3", orderId: 3, kind: "order", timestamp: "2026-11-15T20:01:00Z" },
    ];
    let release!: (value: VoiceCandidate[]) => void;
    const snapshot = new Promise<VoiceCandidate[]>(resolve => { release = resolve; });
    pending.mockImplementationOnce(() => snapshot).mockResolvedValue(candidates);
    const ordinary = controller.refresh();
    await controller.refresh(true);
    release(candidates);
    await ordinary;
    await settle();
    expect(play).toHaveBeenCalledExactlyOnceWith("summary");
    controller.stop();
  });

  it("does not turn the first new order after an empty recovery into a pending summary", async () => {
    const scope = { businessId: 91, branchId: 92 };
    const locks = { request: (_name: string, _options: unknown, run: () => unknown) => Promise.resolve().then(run) } as unknown as Pick<LockManager, "request">;
    const ledger = new VoiceLedger(scope, { locks });
    await ledger.initialize([], []);
    await ledger.setEnabled(true);
    const player = new OrderVoicePlayer();
    const play = vi.spyOn(player, "play").mockImplementation(() => ({ started: Promise.resolve(), finished: Promise.resolve() }));
    const controller = new OrderVoiceController(scope, () => {}, {
      ledger, player,
      baseline: vi.fn().mockResolvedValue({ mutedOrderIds: [], pending: [] }),
      pending: vi.fn().mockResolvedValue([]),
      event: vi.fn().mockResolvedValue([{ key: "order:1", orderId: 1, kind: "order", timestamp: "2026-11-15T20:00:00Z" }]),
    });
    controller.start();
    await settle();
    controller.notice({ event: "order.updated", payload: { order_id: 1 } });
    await settle();
    expect(play).toHaveBeenCalledExactlyOnceWith("order");
    controller.stop();
  });

  it("settles started when the start watchdog expires, allowing the controller to recover", async () => {
    vi.useFakeTimers();
    class PendingAudio extends EventTarget {
      preload = ""; src = "";
      play() { return new Promise<void>(() => {}); }
      pause() {}
    }
    vi.stubGlobal("Audio", PendingAudio);
    const player = new OrderVoicePlayer();
    const playback = player.play("order");
    let outcome = "pending";
    void playback.started.then(() => { outcome = "started"; }, () => { outcome = "rejected"; });
    await vi.advanceTimersByTimeAsync(15_001);
    expect(outcome).toBe("rejected");
    player.stop();
  });

  it("keeps a new playback cancellable after the previous play rejects late", async () => {
    vi.useFakeTimers();
    const first = deferred(), second = deferred();
    let plays = 0;
    class DelayedAudio extends EventTarget {
      preload = ""; src = "";
      play() { return ++plays === 1 ? first.promise : second.promise; }
      pause() {}
    }
    vi.stubGlobal("Audio", DelayedAudio);
    const player = new OrderVoicePlayer();
    const previous = player.play("order");
    void previous.started.catch(() => {});
    const current = player.play("evidence");
    let outcome = "pending";
    void current.finished.then(() => { outcome = "finished"; }, () => { outcome = "rejected"; });
    second.resolve();
    await settle();
    first.reject(new DOMException("Old play aborted", "AbortError"));
    await settle();
    player.stop();
    await settle();
    expect(outcome).toBe("rejected");
  });
});
