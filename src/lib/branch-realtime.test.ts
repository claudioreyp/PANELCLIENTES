import { afterEach, describe, expect, it, vi } from "vitest";
import { subscribeBranch } from "./branch-realtime";
const mocks = vi.hoisted(() => ({ getSession: vi.fn(async () => ({ data: { session: { access_token: "test-session" } } })), unsubscribe: vi.fn() }));
vi.mock("./supabase", () => ({ supabase: { auth: { getSession: mocks.getSession, onAuthStateChange: () => ({ data: { subscription: { unsubscribe: mocks.unsubscribe } } }) } } }));
class FakeSocket {
  static sockets: FakeSocket[] = [];
  onmessage?: (message: { data: string }) => void;
  onclose?: (event: { code: number }) => void;
  close = vi.fn();
  constructor(public url: string) { FakeSocket.sockets.push(this); }
}
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); FakeSocket.sockets = []; });
describe("branch realtime connections", () => {
  it("passes event payloads to voice observers without changing existing callbacks", async () => {
    vi.useFakeTimers(); vi.stubGlobal("WebSocket", FakeSocket);
    const scope = {}, existing = vi.fn(), notice = vi.fn();
    const off1 = subscribeBranch(scope, 1, existing);
    const off2 = subscribeBranch(scope, 1, () => {}, true, notice);
    await vi.advanceTimersByTimeAsync(0);
    const message = { event: "payment_evidence.created", payload: { order_id: 9, id: 15 } };
    FakeSocket.sockets[0].onmessage?.({ data: JSON.stringify(message) });
    expect(notice).toHaveBeenCalledWith(message);
    expect(existing).toHaveBeenCalledTimes(1);
    FakeSocket.sockets[0].onclose?.({ code: 1006 });
    expect(notice).toHaveBeenLastCalledWith({ event: "disconnected" });
    expect(existing).toHaveBeenCalledTimes(1);
    off1(); off2(); await vi.advanceTimersByTimeAsync(0);
  });
  it("notifies opted-in printing consumers on connection and reconnection without extra sockets", async () => {
    vi.useFakeTimers(); vi.stubGlobal("WebSocket", FakeSocket);
    const scope = {}, print = vi.fn(), list = vi.fn();
    const offPrint = subscribeBranch(scope, 1, print, true);
    const offList = subscribeBranch(scope, 1, list);
    await vi.advanceTimersByTimeAsync(0);
    FakeSocket.sockets[0].onmessage?.({ data: '{"event":"connected"}' });
    expect(print).toHaveBeenCalledTimes(1); expect(list).not.toHaveBeenCalled();
    FakeSocket.sockets[0].onclose?.({ code: 1006 });
    await vi.advanceTimersByTimeAsync(4000);
    FakeSocket.sockets[1].onmessage?.({ data: '{"event":"connected"}' });
    expect(print).toHaveBeenCalledTimes(2); expect(list).not.toHaveBeenCalled();
    offPrint(); offList(); await vi.advanceTimersByTimeAsync(0);
  });
  it.each([1008, 1013])("only confirmed revocation invalidates access (socket %i)", async (code) => {
    vi.useFakeTimers(); vi.stubGlobal("WebSocket", FakeSocket);
    const invalidated = vi.fn();
    window.addEventListener("pos:access-invalidated", invalidated);
    const off = subscribeBranch({}, 1, vi.fn());
    await vi.advanceTimersByTimeAsync(0);
    FakeSocket.sockets[0].onclose?.({ code });
    expect(invalidated).toHaveBeenCalledTimes(code === 1008 ? 1 : 0);
    off(); await vi.advanceTimersByTimeAsync(0);
    window.removeEventListener("pos:access-invalidated", invalidated);
  });
  it("shares one connection per session and branch and closes after the last subscriber", async () => {
    vi.useFakeTimers(); vi.stubGlobal("WebSocket", FakeSocket);
    const scope = {}; const one = vi.fn(); const two = vi.fn();
    const off1 = subscribeBranch(scope, 1, one);
    const off2 = subscribeBranch(scope, 1, two);
    await vi.advanceTimersByTimeAsync(0);
    expect(FakeSocket.sockets).toHaveLength(1);
    FakeSocket.sockets[0].onmessage?.({ data: '{"event":"connected"}' });
    expect(one).not.toHaveBeenCalled();
    FakeSocket.sockets[0].onmessage?.({ data: '{"event":"order.updated"}' });
    expect(one).toHaveBeenCalledTimes(1); expect(two).toHaveBeenCalledTimes(1);
    off1(); await vi.advanceTimersByTimeAsync(0); expect(FakeSocket.sockets[0].close).not.toHaveBeenCalled();
    off2(); await vi.advanceTimersByTimeAsync(0); expect(FakeSocket.sockets[0].close).toHaveBeenCalledTimes(1);
  });
  it("never shares sessions or branches and ignores notifications after teardown", async () => {
    vi.useFakeTimers(); vi.stubGlobal("WebSocket", FakeSocket);
    const scope = {}; const callback = vi.fn();
    const off1 = subscribeBranch(scope, 1, callback);
    const off2 = subscribeBranch(scope, 2, vi.fn());
    const off3 = subscribeBranch({}, 1, vi.fn());
    await vi.advanceTimersByTimeAsync(0);
    expect(FakeSocket.sockets).toHaveLength(3);
    off1(); off2(); off3(); await vi.advanceTimersByTimeAsync(0);
    FakeSocket.sockets[0].onmessage?.({ data: '{"event":"order.updated"}' });
    expect(callback).not.toHaveBeenCalled();
  });
});
