import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { OrderPrinting, type PosPrintJob } from "./order-printing";
import { api } from "./api";
import { qzBridge } from "./qz-tray";

vi.mock("./api", async original => ({ ...await original<typeof import("./api")>(), api: vi.fn() }));
vi.mock("./qz-tray", () => ({ qzBridge: { dispatch: vi.fn() } }));
vi.mock("./thermal-print", () => ({ renderThermalDocument: vi.fn(() => "<p>synthetic</p>") }));
let jobs: PosPrintJob[];
const controllers: AbortController[] = [];
const THREE_DAYS = 3 * 24 * 60 * 60 * 1000;
function job(id = "receipt", created_at = new Date().toISOString()): PosPrintJob {
  return { id, order_id: 12, branch_id: 7, job_type: "customer_receipt", status: "pending", retryable: false, attempts: 0, created_at,
    payload: { snapshot_version: 1, printer_name: "Test", paper_width_mm: 80, copies: 1,
      business: { name: "Synthetic" }, branch: { name: "Synthetic" }, ticket: null,
      order: { id: 12, business_id: 2, branch_id: 7, folio: 12, number: "SYNTHETIC",
        channel: "pickup", table_id: null, created_at } as PosPrintJob["payload"]["order"] } };
}
function kitchenJob(id: string, sentAt = new Date().toISOString()): PosPrintJob {
  const document = job(id);
  document.job_type = "kitchen_ticket";
  document.payload.ticket = { id: 21, order_id: 12, status: "queued", station: "Cocina", items: [], print_count: 0, created_at: sentAt };
  return document;
}
function printing(notify = vi.fn()) {
  const controller = new AbortController(); controllers.push(controller);
  return { instance: new OrderPrinting(7, controller.signal, notify, 2), controller, notify };
}
beforeEach(() => {
  localStorage.clear(); vi.clearAllMocks(); vi.useFakeTimers(); vi.setSystemTime(new Date("2026-12-02T15:00:00Z"));
  const queues = new Map<string, Promise<unknown>>();
  Object.defineProperty(navigator, "locks", { configurable: true, value: { request: (key: string, _options: unknown, run: () => Promise<unknown>) => {
    const task = (queues.get(key) ?? Promise.resolve()).then(run); queues.set(key, task.catch(() => {})); return task;
  } } });
  jobs = [job()];
  vi.mocked(api).mockImplementation(async (path, options) => {
    if (path.startsWith("/orders/printing/pending?")) return { branch_id: 7, items: jobs.some(item => item.status === "pending") ? [{ order_id: 12, version: 2 }] : [], next_after_order_id: null };
    if (path === "/orders/12/printing") return { order_id: 12, items: structuredClone(jobs), recoverable_error: false };
    const target = jobs.find(item => path.includes(`/${item.id}/`))!;
    if (path.endsWith("/claim")) { target.status = "claimed"; return { dispatch_allowed: true }; }
    if (path.endsWith("/complete")) {
      const { outcome } = JSON.parse(String(options?.body)); target.status = outcome === "printed" ? "printed" : "failed";
      target.retryable = outcome === "not_sent"; return target;
    }
    throw new Error(`Unexpected ${path}`);
  });
  vi.mocked(qzBridge.dispatch).mockImplementation(async options => { await options.beforeSend(); options.onSending(); });
});
afterEach(() => { controllers.splice(0).forEach(controller => controller.abort()); vi.useRealTimers(); vi.restoreAllMocks(); });

it("automatically retries new unsent work once after one second, then stays silent across reload and days", async () => {
  vi.mocked(qzBridge.dispatch).mockRejectedValue(new Error("No printer"));
  const first = printing(); await first.instance.discover();
  expect(qzBridge.dispatch).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(999); expect(qzBridge.dispatch).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1); expect(qzBridge.dispatch).toHaveBeenCalledTimes(2);
  first.controller.abort(); await vi.advanceTimersByTimeAsync(86400000);
  const next = printing(); await next.instance.discover(); await next.instance.discover();
  expect(qzBridge.dispatch).toHaveBeenCalledTimes(2); expect(next.notify).not.toHaveBeenCalled();
});

it("does not send an overdue second attempt or a previously unseen pending job on reconnect", async () => {
  vi.mocked(qzBridge.dispatch).mockRejectedValueOnce(new Error("No printer"));
  const first = printing();
  await first.instance.discover();
  first.controller.abort();
  jobs.push(kitchenJob("unseen"));
  await vi.advanceTimersByTimeAsync(THREE_DAYS);
  const next = printing();
  await next.instance.discover();
  await vi.advanceTimersByTimeAsync(1000);
  await next.instance.discover();
  expect(qzBridge.dispatch).toHaveBeenCalledTimes(1);
  expect(jobs.map(item => item.status)).toEqual(["pending", "pending"]);
});

it("checks the kitchen dispatch and sale dates when old work is materialized today", async () => {
  const old = new Date(Date.now() - THREE_DAYS).toISOString();
  const receipt = job();
  receipt.payload.order.created_at = old;
  jobs = [receipt, kitchenJob("old-command", old)];
  await printing().instance.discover();
  expect(qzBridge.dispatch).not.toHaveBeenCalled();
});

it("starts the receipt window when an older pickup order first goes to the kitchen", async () => {
  const createdAt = new Date(Date.now() - 10 * 60_000).toISOString();
  const receipt = job();
  const firstCommand = kitchenJob("first-command");
  firstCommand.payload.ticket!.sequence = 1;
  jobs = [receipt, firstCommand];
  for (const document of jobs) document.payload.order.created_at = createdAt;
  await printing().instance.discover();
  expect(jobs.map(document => document.status)).toEqual(["printed", "printed"]);
  expect(vi.mocked(api).mock.calls.some(([path]) => path === "/orders/12/detail")).toBe(false);
});

it.each([true, false])("checks the first kitchen send in order detail for a receipt-only order (recent = %s)", async recent => {
  const now = new Date().toISOString();
  const old = new Date(Date.now() - THREE_DAYS).toISOString();
  const firstSend = recent ? now : old;
  const receipt = job();
  receipt.payload.order.created_at = old;
  jobs = [receipt];
  const original = vi.mocked(api).getMockImplementation()!;
  vi.mocked(api).mockImplementation(async (path, options) => {
    if (path === "/orders/12/detail") return {
      order: { ...receipt.payload.order, sent_to_kitchen_at: firstSend },
      tickets: [
        { id: 21, order_id: 12, branch_id: 7, business_id: 2, sequence: 1, created_at: firstSend, fired_at: firstSend },
        { id: 22, order_id: 12, branch_id: 7, business_id: 2, sequence: 2, created_at: now, fired_at: now },
      ],
    };
    return original(path, options);
  });
  await printing().instance.discover();
  expect(vi.mocked(api).mock.calls.some(([path]) => path === "/orders/12/detail")).toBe(true);
  expect(receipt.status).toBe(recent ? "printed" : "pending");
  expect(qzBridge.dispatch).toHaveBeenCalledTimes(recent ? 1 : 0);
});

it("prints a new checkout and a new kitchen addition for a table opened yesterday", async () => {
  jobs = [job(), kitchenJob("addition")];
  for (const document of jobs) {
    document.payload.order.channel = "dine_in";
    document.payload.order.table_id = 4;
    document.payload.order.created_at = new Date(Date.now() - 86400000).toISOString();
  }
  await printing().instance.discover();
  expect(jobs.map(item => item.status)).toEqual(["printed", "printed"]);
  expect(qzBridge.dispatch).toHaveBeenCalledTimes(2);
});

it.each(["before claim", "after claim"] as const)("checks the two-minute deadline immediately before sending (%s)", async phase => {
  const sendToPrinter = vi.fn();
  const expiresAt = Date.now() + 120000;
  vi.mocked(qzBridge.dispatch).mockImplementation(async options => {
    if (phase === "before claim") vi.setSystemTime(expiresAt);
    await options.beforeSend();
    if (phase === "after claim") vi.setSystemTime(expiresAt);
    options.onSending();
    sendToPrinter();
  });
  const { instance } = printing();
  await instance.discover();
  await vi.advanceTimersByTimeAsync(1000);
  await instance.discover();
  expect(sendToPrinter).not.toHaveBeenCalled();
  const claims = vi.mocked(api).mock.calls.filter(([path]) => path.endsWith("/claim"));
  expect(claims).toHaveLength(phase === "before claim" ? 0 : 1);
  if (phase === "after claim") expect(jobs[0]).toMatchObject({ status: "failed", retryable: true });
});

it("prints only the explicitly requested copy when the order has expired automatic documents", async () => {
  const old = new Date(Date.now() - THREE_DAYS).toISOString();
  jobs = [job("old-receipt", old), kitchenJob("old-command", old)];
  const { instance } = printing();
  await instance.discover();
  await instance.run(12, true);
  expect(qzBridge.dispatch).not.toHaveBeenCalled();
  const original = vi.mocked(api).getMockImplementation()!;
  vi.mocked(api).mockImplementation(async (path, options) => {
    if (path === "/orders/12/printing" && options?.method === "POST") {
      expect(JSON.parse(String(options.body))).toMatchObject({ job_type: "kitchen_ticket", kitchen_ticket_id: 21 });
      const copy = kitchenJob("requested-copy", old);
      jobs.push(copy);
      return copy;
    }
    return original(path, options);
  });
  await instance.manual({ orderId: 12, branchId: 7, orderVersion: 2, ticketId: 21, ticketVersion: 1 });
  await instance.discover();
  expect(qzBridge.dispatch).toHaveBeenCalledTimes(1);
  expect(jobs.map(item => item.status)).toEqual(["pending", "pending", "printed"]);
});

it("waits for the operator when the server creates a manual copy but its response is lost", async () => {
  const old = new Date(Date.now() - THREE_DAYS).toISOString();
  jobs = [kitchenJob("old-command", old)];
  const copy = job("manual-receipt");
  copy.payload.order.channel = "dine_in";
  copy.payload.order.table_id = 4;
  copy.payload.order.created_at = old;
  const keys: (string | undefined)[] = [];
  const original = vi.mocked(api).getMockImplementation()!;
  vi.mocked(api).mockImplementation(async (path, options) => {
    if (path === "/orders/12/printing" && options?.method === "POST") {
      keys.push(options.idempotencyKey);
      if (keys.length === 1) {
        jobs.push(copy);
        throw new Error("Connection lost after creating copy");
      }
      return copy;
    }
    return original(path, options);
  });
  const { instance } = printing();
  const request = { orderId: 12, branchId: 7, orderVersion: 2 };
  await instance.manual(request);
  await instance.discover();
  expect(keys).toHaveLength(1);
  expect(qzBridge.dispatch).not.toHaveBeenCalled();
  await instance.manual(request);
  expect(keys[0]).toBeTruthy();
  expect(keys).toEqual([keys[0], keys[0]]);
  expect(qzBridge.dispatch).toHaveBeenCalledTimes(1);
  expect(jobs.map(item => item.status)).toEqual(["pending", "printed"]);
});

it.each(["customer_receipt", "kitchen_ticket"] as const)("sends a new addition while a manual %s has an unknown ID", async kind => {
  jobs = [];
  const copy = kind === "customer_receipt" ? job("copy") : kitchenJob("copy");
  const original = vi.mocked(api).getMockImplementation()!;
  vi.mocked(api).mockImplementation(async (path, options) => {
    if (path === "/orders/12/printing" && options?.method === "POST") {
      jobs.push(copy);
      throw new Error("Connection lost after creating copy");
    }
    return original(path, options);
  });
  const { instance } = printing();
  await instance.manual({
    orderId: 12, branchId: 7, orderVersion: 2,
    ...(kind === "kitchen_ticket" ? { ticketId: 21, ticketVersion: 1 } : {}),
  });
  const addition = kitchenJob("addition");
  addition.payload.ticket!.id = 22;
  addition.payload.ticket!.sequence = 2;
  jobs.push(addition);
  await instance.discover();
  expect(jobs.map(item => item.status)).toEqual(["pending", "printed"]);
  expect(qzBridge.dispatch).toHaveBeenCalledTimes(1);
});

it("restores a safe retry after remount even when the failed job disappeared from the pending queue", async () => {
  vi.mocked(qzBridge.dispatch).mockImplementationOnce(async options => { await options.beforeSend(); throw new Error("Not sent"); });
  const first = printing(); await first.instance.run(12); first.controller.abort();
  expect(jobs[0]).toMatchObject({ status: "failed", retryable: true });
  await vi.advanceTimersByTimeAsync(1000);
  const next = printing(); await next.instance.discover();
  expect(qzBridge.dispatch).toHaveBeenCalledTimes(2); expect(jobs[0].status).toBe("printed");
  const claims = vi.mocked(api).mock.calls.filter(([path]) => path.endsWith("/claim"));
  expect(JSON.parse(String(claims[1][1]?.body)).retry_not_sent).toBe(true);
});

it("keeps a dismissed notice closed while performing its remaining safe retry", async () => {
  vi.mocked(qzBridge.dispatch).mockRejectedValue(new Error("No printer"));
  const first = printing(); await first.instance.run(12);
  first.instance.dismiss(first.notify.mock.lastCall![0]); await vi.advanceTimersByTimeAsync(0);
  first.notify.mockClear(); await vi.advanceTimersByTimeAsync(1000);
  expect(qzBridge.dispatch).toHaveBeenCalledTimes(2); expect(first.notify).not.toHaveBeenCalled();
});

it("prints a new addition without resurrecting the exhausted older document's warning", async () => {
  jobs = [job("old")];
  vi.mocked(qzBridge.dispatch).mockRejectedValueOnce(new Error("No printer")).mockRejectedValueOnce(new Error("No printer"));
  const first = printing(); await first.instance.discover(); await vi.advanceTimersByTimeAsync(1000);
  first.notify.mockClear();
  jobs.push(kitchenJob("addition"));
  await first.instance.discover();
  expect(qzBridge.dispatch).toHaveBeenCalledTimes(3);
  expect(jobs[0].status).toBe("pending"); expect(jobs[1].status).toBe("printed");
  expect(first.notify).toHaveBeenLastCalledWith(expect.objectContaining({ warning: false, message: expect.stringContaining("Comanda enviada"), jobIds: ["addition"] }));
});

it("does not retry unknown sends or repeat their warning on discovery", async () => {
  vi.mocked(qzBridge.dispatch).mockImplementationOnce(async options => { await options.beforeSend(); options.onSending(); throw new Error("Unknown"); });
  const first = printing(); await first.instance.run(12); first.notify.mockClear();
  await vi.advanceTimersByTimeAsync(2000); await first.instance.discover();
  expect(qzBridge.dispatch).toHaveBeenCalledTimes(1); expect(first.notify).not.toHaveBeenCalled();
});

it("does not let another tab consume a second dispatch or publish empty print notices", async () => {
  const first = printing(), second = printing();
  await Promise.all([first.instance.run(12), second.instance.run(12)]);
  expect(qzBridge.dispatch).toHaveBeenCalledTimes(1); expect(second.notify).not.toHaveBeenCalled();
});

it("fails quietly once when durable storage is unavailable, while explicit printing still works", async () => {
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("Full"); });
  const first = printing(); await first.instance.discover(); await first.instance.discover();
  expect(qzBridge.dispatch).not.toHaveBeenCalled(); expect(first.notify).toHaveBeenCalledTimes(1);
  await first.instance.run(12, true); expect(qzBridge.dispatch).toHaveBeenCalledTimes(1);
});

it("rejects a foreign-business payload before dispatch", async () => {
  jobs[0].payload.order.business_id = 9;
  await printing().instance.run(12); expect(qzBridge.dispatch).not.toHaveBeenCalled();
});

it("retires a queued retry after explicit success without resetting its history", async () => {
  vi.mocked(qzBridge.dispatch).mockRejectedValueOnce(new Error("No printer"));
  const first = printing(); await first.instance.run(12); await first.instance.run(12, true);
  first.controller.abort(); await vi.advanceTimersByTimeAsync(2000);
  const reads = vi.mocked(api).mock.calls.filter(([path]) => path === "/orders/12/printing").length;
  const next = printing(); await next.instance.discover();
  expect(vi.mocked(api).mock.calls.filter(([path]) => path === "/orders/12/printing")).toHaveLength(reads);
  expect(qzBridge.dispatch).toHaveBeenCalledTimes(2); expect(next.notify).not.toHaveBeenCalled();
});
