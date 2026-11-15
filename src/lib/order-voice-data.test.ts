import { beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "./api";
import { loadOrderDetail } from "./orders";
import type { KitchenTicket, OrderDetail, OrderPaymentRequest, OrderWorkspaceItem, PaymentEvidence } from "../types";

vi.mock("./api", () => ({ api: vi.fn() }));
vi.mock("./orders", () => ({ loadOrderDetail: vi.fn() }));

const scope = { businessId: 2, branchId: 7 };
const time = "2026-11-15T14:00:00.000Z";
let voice: typeof import("./order-voice-data");
let commands: KitchenTicket[];
let evidences: PaymentEvidence[];
let workspace: OrderWorkspaceItem[];
let orders: Map<number, OrderDetail>;

function ticket(orderId: number, changes: Partial<KitchenTicket> = {}): KitchenTicket {
  return { id: orderId * 10, order_id: orderId, source: "whatsapp_agent", kind: "standard", sequence: 1,
    status: "queued", created_at: time, fired_at: time, station: "kitchen", items: [], print_count: 0, ...changes };
}
function evidence(evidenceId: number, orderId: number, changes: Partial<PaymentEvidence> = {}): PaymentEvidence {
  return { id: evidenceId, order_id: orderId, provider: "yape", payment_request_id: null,
    status: "evidence_received", warnings: [], image_url: `/images/${evidenceId}`, created_at: time, ...changes };
}
function order(orderId: number, changes: Partial<OrderDetail> = {}): OrderDetail {
  return { id: orderId, business_id: scope.businessId, branch_id: scope.branchId, number: String(orderId),
    source: "whatsapp_agent", channel: "delivery", status: "sent_to_kitchen", payment_method: "cash",
    payment_status: "pending", subtotal: 10, discount: 0, delivery_fee: 0, total: 10, version: 1,
    created_at: "2026-10-01T14:00:00Z", submitted_at: time, sent_to_kitchen_at: time, items: [], payments: [],
    payment_evidences: [], payment_requests: [], kitchen_tickets: [ticket(orderId)], paid_amount: 0, remaining_amount: 10, ...changes };
}
function row(orderId: number, changes: Partial<OrderWorkspaceItem> = {}): OrderWorkspaceItem {
  return { id: orderId, number: String(orderId), source: "whatsapp_agent", channel: "delivery",
    status: "sent_to_kitchen", payment_status: "pending", created_at: time, total: 10, delivery_fee: 0,
    requires_review: false, item_count: 1, version: 1, ...changes };
}
function request(requestId: string, orderId: number, purpose: "addition" | "delivery"): OrderPaymentRequest {
  return { id: requestId, order_id: orderId, purpose, method: "yape", amount: 5, status: "pending", version: 1, items: [] };
}
function installApi() {
  vi.mocked(api).mockImplementation(async path => {
    const url = new URL(path, "https://pos.invalid");
    if (url.pathname === "/payment-evidence") return structuredClone(evidences.filter(item => item.status === url.searchParams.get("status")));
    if (url.pathname === "/kitchen/commands") {
      const page = Number(url.searchParams.get("page"));
      return { items: structuredClone(commands.slice((page - 1) * 100, page * 100)), total: commands.length,
        page, page_size: 100, active_count: commands.length, view: "active" };
    }
    if (url.pathname === "/orders/workspace") {
      const page = Number(url.searchParams.get("page"));
      return { items: structuredClone(workspace.slice((page - 1) * 100, page * 100)), total: workspace.length,
        page, page_size: 100, period: "all", view: "orders" };
    }
    throw new Error(`Unexpected read: ${path}`);
  });
  vi.mocked(loadOrderDetail).mockImplementation(async orderId => {
    const result = orders.get(orderId);
    if (!result) throw new Error("Missing synthetic order");
    return structuredClone(result);
  });
}

beforeEach(async () => {
  vi.resetAllMocks();
  vi.resetModules();
  commands = []; evidences = []; workspace = []; orders = new Map();
  voice = await import("./order-voice-data");
  installApi();
});

describe("voice candidates from authoritative pending data", () => {
  it("finds an old cash draft newly confirmed, without scanning order history", async () => {
    commands = [ticket(1)]; orders.set(1, order(1));
    expect(await voice.loadVoicePending(scope)).toEqual([{ key: "order:1", orderId: 1, kind: "order", timestamp: time }]);
    expect(api).toHaveBeenCalledTimes(6);
    expect(vi.mocked(api).mock.calls.every(([path, options]) => !path.includes("workspace") && !options)).toBe(true);
    expect(loadOrderDetail).toHaveBeenCalledWith(1, 7, true);
  });

  it("excludes known cash orders and receipt IDs before any detail reads, without hiding a new capture of the same order", async () => {
    commands = [ticket(1), ticket(2)];
    const oldReceipt = evidence(11, 1, { status: "under_review" });
    const newReceipt = evidence(12, 1, { payment_request_id: "delivery-1" });
    evidences = [oldReceipt, newReceipt, evidence(21, 2)];
    orders.set(1, order(1, { payment_evidences: [newReceipt, oldReceipt], payment_requests: [request("delivery-1", 1, "delivery")] }));
    const result = await voice.loadVoicePending(scope, new Set(["order:1", "order:2", "evidence:11", "evidence:21"]));
    expect(result.map(item => item.key)).toEqual(["evidence:12"]);
    expect(vi.mocked(loadOrderDetail).mock.calls.map(([orderId]) => orderId)).toEqual([1, 1]);
  });

  it("does not refetch details of a large historical pending collection already in the ledger", async () => {
    commands = Array.from({ length: 105 }, (_, index) => ticket(index + 1));
    evidences = Array.from({ length: 105 }, (_, index) => evidence(index + 1, index + 1));
    const excluded = new Set(commands.flatMap(item => [`order:${item.order_id}`, `evidence:${item.order_id}`]));
    expect(await voice.loadVoicePending(scope, excluded)).toEqual([]);
    expect(loadOrderDetail).not.toHaveBeenCalled();
    expect(vi.mocked(api).mock.calls.some(([path]) => path.includes("workspace"))).toBe(false);
  });

  it.each(["pos", "manual", "integration", "online"])("ignores a %s order despite agent-shaped kitchen metadata", async source => {
    commands = [ticket(1)]; orders.set(1, order(1, { source }));
    expect(await voice.loadVoicePending(scope)).toEqual([]);
  });

  it("does not convert additions, modifications, missing sequence or secondary standards into new cash orders", async () => {
    commands = [ticket(1, { kind: "addition", sequence: 2 }), ticket(2, { kind: "modification" }),
      ticket(3, { sequence: undefined }), ticket(4, { sequence: 2 })];
    expect(await voice.loadVoicePending(scope)).toEqual([]);
    expect(loadOrderDetail).not.toHaveBeenCalled();
  });

  it.each([
    { status: "draft" }, { status: "pending_confirmation" }, { status: "cancelled" },
    { sent_to_kitchen_at: null }, { sent_to_kitchen_at: "invalid" }, { payment_method: "yape" },
    { kitchen_tickets: [ticket(1, { status: "ready" })] },
  ])("does not announce a cash candidate without fresh confirmation: %j", async changes => {
    commands = [ticket(1)]; orders.set(1, order(1, changes));
    expect(await voice.loadVoicePending(scope)).toEqual([]);
  });

  it("labels the first original receipt as an order, and a replacement or other concept as evidence", async () => {
    const first = evidence(11, 1);
    const old = evidence(20, 2, { status: "rejected", created_at: "2026-11-14T10:00:00Z" });
    const replacement = evidence(21, 2);
    const delivery = evidence(31, 3, { payment_request_id: "delivery-3" });
    const addition = evidence(41, 4, { payment_request_id: "addition-4", status: "under_review" });
    evidences = [first, replacement, delivery, addition];
    orders.set(1, order(1, { payment_method: "yape", payment_evidences: [first], kitchen_tickets: [] }));
    orders.set(2, order(2, { payment_method: "yape", payment_evidences: [replacement, old] }));
    orders.set(3, order(3, { payment_method: "cash", payment_evidences: [delivery], payment_requests: [request("delivery-3", 3, "delivery")] }));
    orders.set(4, order(4, { payment_evidences: [addition], payment_requests: [request("addition-4", 4, "addition")] }));
    const result = await voice.loadVoicePending(scope);
    expect(result.map(item => [item.key, item.kind])).toEqual([
      ["evidence:11", "order"], ["evidence:21", "evidence"], ["evidence:31", "evidence"], ["evidence:41", "evidence"],
    ]);
  });

  it("does not sound for a Yape draft, paid/rejected evidence, another provider or manual-order receipt", async () => {
    const original = evidence(11, 1);
    evidences = [original, evidence(21, 2, { provider: "other" })];
    orders.set(1, order(1, { source: "pos", payment_evidences: [original] }));
    orders.set(3, order(3, { status: "draft", payment_method: "yape" }));
    expect(await voice.loadVoicePending(scope)).toEqual([]);
    expect(loadOrderDetail).toHaveBeenCalledTimes(2);
  });

  it("rechecks a receipt that was approved before the detail read", async () => {
    evidences = [evidence(11, 1)];
    orders.set(1, order(1, { payment_evidences: [evidence(11, 1, { status: "paid" })] }));
    expect(await voice.loadVoicePending(scope)).toEqual([]);
  });

  it("rejects an orphan or foreign payment request rather than inventing a linkage", async () => {
    const receipt = evidence(11, 1, { payment_request_id: "delivery-1" });
    evidences = [receipt]; orders.set(1, order(1, { payment_evidences: [receipt] }));
    await expect(voice.loadVoicePending(scope)).rejects.toThrow("verificar");
  });

  it("rejects detail from another business or branch", async () => {
    commands = [ticket(1)]; orders.set(1, order(1, { business_id: 5 }));
    await expect(voice.loadVoicePending(scope)).rejects.toThrow("verificar");
    orders.set(1, order(1, { branch_id: 8 }));
    await expect(voice.loadVoicePending(scope)).rejects.toThrow("verificar");
  });

  it("does not publish half a pending snapshot if the second scan changes", async () => {
    commands = [ticket(1)]; orders.set(1, order(1));
    let reads = 0;
    vi.mocked(loadOrderDetail).mockImplementation(async () => {
      reads++;
      return order(1, reads === 1 ? {} : { kitchen_tickets: [ticket(1, { status: "ready" })] });
    });
    await expect(voice.loadVoicePending(scope)).rejects.toThrow("cambiaron");
  });

  it("limits detail concurrency to four, including a collection spanning multiple pages", async () => {
    commands = Array.from({ length: 102 }, (_, index) => ticket(index + 1));
    let active = 0; let maximum = 0;
    vi.mocked(loadOrderDetail).mockImplementation(async orderId => {
      active++; maximum = Math.max(maximum, active);
      await new Promise(resolve => setTimeout(resolve, 0));
      active--; return order(orderId);
    });
    expect(await voice.loadVoicePending(scope)).toHaveLength(102);
    expect(maximum).toBe(4);
    expect(vi.mocked(api).mock.calls.filter(([path]) => path.includes("/kitchen/commands"))).toHaveLength(4);
  });
});

describe("first silent baseline", () => {
  it("reads all workspace pages once per consistency pass, muting old ready originals but retaining old drafts", async () => {
    workspace = Array.from({ length: 103 }, (_, index) => row(index + 1));
    workspace[0] = row(1, { status: "ready" });
    workspace[1] = row(2, { status: "draft" });
    workspace[2] = row(3, { status: "pending_confirmation" });
    workspace[3] = row(4, { source: "pos" });
    const baseline = await voice.loadVoiceBaseline(scope);
    expect(baseline.mutedOrderIds).toContain(1);
    expect(baseline.mutedOrderIds).not.toContain(2);
    expect(baseline.mutedOrderIds).not.toContain(3);
    expect(baseline.mutedOrderIds).not.toContain(4);
    expect(baseline.pending).toEqual([]);
    expect(vi.mocked(api).mock.calls.filter(([path]) => path.includes("workspace"))).toHaveLength(4);
    expect(loadOrderDetail).not.toHaveBeenCalled();
  });

  it("keeps cash silencing separate from every future receipt identity of that order", async () => {
    workspace = [row(1, { status: "confirmed" })];
    const initial = evidence(11, 1); evidences = [initial];
    orders.set(1, order(1, { payment_method: "yape", payment_evidences: [initial] }));
    const baseline = await voice.loadVoiceBaseline(scope);
    expect(baseline.mutedOrderIds).toEqual([1]);
    expect(baseline.pending.map(item => item.key)).toEqual(["evidence:11"]);
    const replacement = evidence(12, 1);
    evidences = [replacement];
    orders.set(1, order(1, { payment_method: "yape", payment_evidences: [replacement, { ...initial, status: "rejected" }] }));
    const next = await voice.loadVoiceEvent(scope, { event: "payment_evidence.created", payload: { evidence: replacement } });
    expect(next.map(item => [item.key, item.kind])).toEqual([["evidence:12", "evidence"]]);
  });

  it("rejects a partial or changing workspace, leaving initialization to the caller", async () => {
    workspace = [row(1)];
    const installed = vi.mocked(api).getMockImplementation()!;
    let workspaceReads = 0;
    vi.mocked(api).mockImplementation(async (path, options) => {
      const result = await installed(path, options);
      if (path.includes("workspace") && ++workspaceReads === 2) return { ...result as object, items: [] };
      return result;
    });
    await expect(voice.loadVoiceBaseline(scope)).rejects.toThrow("cambiaron");
  });
});

describe("socket hints", () => {
  it("accepts wrapped and bare evidence payloads, but verifies details instead of trusting them", async () => {
    const receipt = evidence(11, 1);
    orders.set(1, order(1, { payment_method: "yape", payment_evidences: [receipt] }));
    expect(await voice.loadVoiceEvent(scope, { event: "payment_evidence.created", payload: receipt })).toHaveLength(1);
    orders.set(1, order(1, { source: "pos", payment_evidences: [receipt] }));
    expect(await voice.loadVoiceEvent(scope, { event: "payment_evidence.created", payload: { order: order(1), evidence: receipt } })).toEqual([]);
    expect(loadOrderDetail).toHaveBeenCalledTimes(2);
  });

  it("ignores unrelated, malformed, conflicting or foreign-scope hints without reading", async () => {
    for (const event of [
      { event: "connected", payload: {} }, { event: "human.requested", payload: { order_id: 1 } },
      { event: "order.created", payload: { id: 1, branch_id: 8 } },
      { event: "payment_evidence.created", payload: { order: { id: 1 }, evidence: { order_id: 2 } } },
      { event: "order.updated", payload: "invalid" },
    ]) expect(await voice.loadVoiceEvent(scope, event)).toEqual([]);
    expect(loadOrderDetail).not.toHaveBeenCalled();
  });

  it("does not authorize a cash order from a foreign nested kitchen ticket", async () => {
    const foreign = Object.assign(ticket(1), { business_id: 5 });
    orders.set(1, order(1, { kitchen_tickets: [foreign] }));
    expect(await voice.loadVoiceEvent(scope, { event: "order.updated", payload: { id: 1 } })).toEqual([]);
  });

  it("rejects an older in-flight detail invalidated by a newer event", async () => {
    let resolveOld: (value: OrderDetail) => void = () => {};
    vi.mocked(loadOrderDetail).mockImplementationOnce(() => new Promise(resolve => { resolveOld = resolve; }))
      .mockResolvedValueOnce(order(1, { status: "cancelled" }));
    const old = voice.loadVoiceEvent(scope, { event: "order.updated", payload: { id: 1 } });
    const assertion = expect(old).rejects.toThrow("cambiaron");
    await Promise.resolve();
    expect(await voice.loadVoiceEvent(scope, { event: "order.updated", payload: { id: 1 } })).toEqual([]);
    resolveOld(order(1));
    await assertion;
  });
});
