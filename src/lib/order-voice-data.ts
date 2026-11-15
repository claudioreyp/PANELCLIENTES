import { api } from "./api";
import { loadActiveCommands } from "./digital-command-data";
import { loadOrderDetail } from "./orders";
import { parsePosDate } from "./pos-dates";
import type { KitchenTicket, OrderDetail, OrderWorkspaceResponse, PaymentEvidence } from "../types";

export type VoiceScope = { businessId: number; branchId: number };
export type VoiceCandidate = {
  key: string;
  orderId: number;
  evidenceId?: number;
  kind: "order" | "evidence";
  timestamp: string;
};

const AGENT_SOURCES = new Set(["whatsapp_agent", "agent", "n8n", "whatsapp"]);
const OPEN_EVIDENCE = new Set(["evidence_received", "under_review"]);
const ACTIVE_TICKETS = new Set(["queued", "preparing"]);
const CASH_STATUSES = new Set(["confirmed", "sent_to_kitchen", "preparing", "ready"]);
const EVENTS = new Set([
  "order.created", "order.updated", "kitchen.ticket_created", "kitchen.ticket_updated",
  "payment_evidence.created", "payment_evidence.reviewed", "payment_evidence.invalid",
]);
const PAGE_SIZE = 100;
const MAX_BASELINE_PAGES = 1000;
const DETAIL_TTL_MS = 1000;
const changed = () => new Error("Los pedidos cambiaron durante la consulta. Vuelve a actualizar los avisos.");
const incomplete = () => new Error("No se pudo verificar la información completa de los avisos.");

function object(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}
function id(value: unknown): value is number { return Number.isSafeInteger(value) && Number(value) > 0; }
function agent(source: unknown) { return typeof source === "string" && AGENT_SOURCES.has(source.trim().toLowerCase()); }
function validateScope(scope: VoiceScope) {
  if (!id(scope.businessId) || !id(scope.branchId)) throw incomplete();
}
function belongs(value: unknown, scope: VoiceScope) {
  const item = object(value);
  return Boolean(item && (item.business_id == null || item.business_id === scope.businessId)
    && (item.branch_id == null || item.branch_id === scope.branchId));
}
function timestamp(value: unknown): string | null {
  if (typeof value !== "string" || !value.trim()) return null;
  const date = parsePosDate(value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}
function originalTicket(ticket: KitchenTicket) {
  return ticket.kind === "standard" && ticket.sequence === 1 && ACTIVE_TICKETS.has(ticket.status);
}

// Sharing is limited to brief, verified reads. An event invalidates its order,
// including an in-flight older response; nothing here persists customer data.
type DetailEntry = { promise: Promise<OrderDetail>; expiresAt: number; settled: boolean };
const details = new Map<string, DetailEntry>();
let activeDetails = 0;
const detailQueue: Array<() => void> = [];
async function limited<T>(read: () => Promise<T>): Promise<T> {
  if (activeDetails >= 4) await new Promise<void>(resolve => detailQueue.push(resolve));
  else activeDetails++;
  try { return await read(); }
  finally {
    const next = detailQueue.shift();
    if (next) next();
    else activeDetails--;
  }
}
function detailKey(scope: VoiceScope, orderId: number) { return `${scope.businessId}:${scope.branchId}:${orderId}`; }
function invalidateDetail(scope: VoiceScope, orderId: number) { details.delete(detailKey(scope, orderId)); }
async function detail(scope: VoiceScope, orderId: number, fresh = false): Promise<OrderDetail> {
  const key = detailKey(scope, orderId);
  const now = Date.now();
  for (const [cachedKey, cached] of details) if (cached.settled && cached.expiresAt <= now) details.delete(cachedKey);
  let entry = details.get(key);
  if (!entry || (entry.settled && (fresh || entry.expiresAt <= now))) {
    const next: DetailEntry = { promise: Promise.resolve(null as unknown as OrderDetail), expiresAt: 0, settled: false };
    next.promise = limited(async () => {
      const result = await loadOrderDetail(orderId, scope.branchId, true);
      if (result.id !== orderId || result.business_id !== scope.businessId || result.branch_id !== scope.branchId) throw incomplete();
      return result;
    }).then(result => {
      if (details.get(key) !== next) throw changed();
      next.settled = true;
      next.expiresAt = Date.now() + DETAIL_TTL_MS;
      return result;
    }, error => {
      if (details.get(key) === next) details.delete(key);
      throw error;
    });
    details.set(key, next);
    entry = next;
  }
  return entry.promise;
}

function cashCandidate(order: OrderDetail, scope: VoiceScope): VoiceCandidate | null {
  if (!agent(order.source) || order.payment_method !== "cash" || !CASH_STATUSES.has(order.status)) return null;
  const sent = timestamp(order.sent_to_kitchen_at);
  if (!sent || !Array.isArray(order.kitchen_tickets) || !order.kitchen_tickets.some(ticket =>
    id(ticket.id) && ticket.order_id === order.id && belongs(ticket, scope) && originalTicket(ticket))) return null;
  return { key: `order:${order.id}`, orderId: order.id, kind: "order", timestamp: sent };
}

function evidenceCandidates(order: OrderDetail, scope: VoiceScope, wanted?: Set<number>): VoiceCandidate[] {
  if (!agent(order.source)) return [];
  if (!Array.isArray(order.payment_evidences)) throw incomplete();
  const evidence = order.payment_evidences;
  const unique = new Set<number>();
  for (const item of evidence) {
    if (!id(item.id) || item.order_id !== order.id || !belongs(item, scope) || unique.has(item.id)) throw incomplete();
    unique.add(item.id);
  }
  if (wanted && [...wanted].some(evidenceId => !unique.has(evidenceId))) throw changed();
  // The complete detail preserves superseded/rejected original captures, so a
  // replacement cannot be mistaken for the first receipt of a new order.
  const original = evidence.filter(item => item.payment_request_id == null).sort((left, right) => {
    const leftTime = timestamp(left.created_at);
    const rightTime = timestamp(right.created_at);
    return leftTime && rightTime ? leftTime.localeCompare(rightTime) || left.id - right.id : left.id - right.id;
  })[0]?.id;
  return evidence.flatMap(item => {
    if ((wanted && !wanted.has(item.id)) || item.provider?.toLowerCase() !== "yape" || !OPEN_EVIDENCE.has(item.status)) return [];
    if (item.payment_request_id != null) {
      const request = order.payment_requests?.find(candidate => candidate.id === item.payment_request_id);
      if (!request || request.order_id !== order.id || !["addition", "delivery"].includes(request.purpose) || request.method !== "yape") throw incomplete();
    }
    const created = timestamp(item.created_at);
    if (!created) throw incomplete();
    return [{ key: `evidence:${item.id}`, orderId: order.id, evidenceId: item.id,
      kind: item.payment_request_id == null && item.id === original ? "order" as const : "evidence" as const, timestamp: created }];
  });
}

function canonical(candidates: VoiceCandidate[]) {
  return [...candidates].sort((left, right) => left.key.localeCompare(right.key));
}
function signature(candidates: VoiceCandidate[]) { return JSON.stringify(canonical(candidates)); }

async function pendingScan(scope: VoiceScope, fresh: boolean, excludedKeys: ReadonlySet<string>): Promise<VoiceCandidate[]> {
  const [commands, received, reviewing] = await Promise.all([
    loadActiveCommands(scope.branchId),
    api<PaymentEvidence[]>(`/payment-evidence?branch_id=${scope.branchId}&status=evidence_received`),
    api<PaymentEvidence[]>(`/payment-evidence?branch_id=${scope.branchId}&status=under_review`),
  ]);
  const cashOrders = new Set<number>();
  for (const ticket of commands.items) {
    if (!id(ticket.id) || !id(ticket.order_id) || !belongs(ticket, scope)) throw incomplete();
    if (!excludedKeys.has(`order:${ticket.order_id}`) && originalTicket(ticket)
      && (ticket.source == null || agent(ticket.source))) cashOrders.add(ticket.order_id);
  }
  if (!Array.isArray(received) || !Array.isArray(reviewing)) throw incomplete();
  const evidenceByOrder = new Map<number, Set<number>>();
  const owners = new Map<number, number>();
  for (const item of [...received, ...reviewing]) {
    if (!id(item.id) || !id(item.order_id) || !belongs(item, scope)) throw incomplete();
    if (owners.has(item.id) && owners.get(item.id) !== item.order_id) throw incomplete();
    owners.set(item.id, item.order_id);
    if (excludedKeys.has(`evidence:${item.id}`) || item.provider?.toLowerCase() !== "yape" || !OPEN_EVIDENCE.has(item.status)) continue;
    const wanted = evidenceByOrder.get(item.order_id) || new Set<number>();
    wanted.add(item.id);
    evidenceByOrder.set(item.order_id, wanted);
  }
  const orderIds = [...new Set([...cashOrders, ...evidenceByOrder.keys()])];
  const result = await Promise.all(orderIds.map(async orderId => {
    const order = await detail(scope, orderId, fresh);
    const cash = cashOrders.has(orderId) ? cashCandidate(order, scope) : null;
    const wanted = evidenceByOrder.get(orderId);
    return [...(cash ? [cash] : []), ...(wanted ? evidenceCandidates(order, scope, wanted) : [])];
  }));
  return canonical(result.flat());
}

/** Recovery reads pending work only, twice; a partial/changing collection never advances the caller's ledger. */
export async function loadVoicePending(scope: VoiceScope, excludedKeys: ReadonlySet<string> = new Set()): Promise<VoiceCandidate[]> {
  validateScope(scope);
  // The caller owns the persistent ledger. Freeze its exclusions for this read
  // so concurrent socket handling cannot turn the second pass into a partial one.
  const excluded = new Set(excludedKeys);
  const first = await pendingScan(scope, false, excluded);
  const second = await pendingScan(scope, true, excluded);
  if (signature(first) !== signature(second)) throw changed();
  return second;
}

async function workspaceSnapshot(scope: VoiceScope): Promise<{ mutedOrderIds: number[]; signature: string }> {
  const rows = new Map<number, { id: number; muted: boolean }>();
  let total: number | undefined;
  let pages = 1;
  for (let page = 1; page <= pages; page++) {
    const result = await api<OrderWorkspaceResponse>(`/orders/workspace?branch_id=${scope.branchId}&period=all&view=orders&page=${page}&page_size=${PAGE_SIZE}`);
    if (!result || result.period !== "all" || result.view !== "orders" || result.page !== page || result.page_size !== PAGE_SIZE
      || !Number.isSafeInteger(result.total) || result.total < 0 || !Array.isArray(result.items) || !belongs(result, scope)) throw incomplete();
    if (total === undefined) {
      total = result.total;
      pages = Math.ceil(total / PAGE_SIZE);
      if (pages > MAX_BASELINE_PAGES) throw new Error("Hay demasiados pedidos para verificar los avisos. No se inicializó el sonido.");
    }
    if (result.total !== total || result.items.length !== Math.min(PAGE_SIZE, Math.max(0, total - (page - 1) * PAGE_SIZE))) throw changed();
    for (const item of result.items) {
      if (!id(item.id) || typeof item.source !== "string" || typeof item.status !== "string" || !belongs(item, scope) || rows.has(item.id)) throw changed();
      rows.set(item.id, { id: item.id, muted: agent(item.source) && !["draft", "pending_confirmation"].includes(item.status) });
    }
  }
  if (rows.size !== total) throw changed();
  const sorted = [...rows.values()].sort((left, right) => left.id - right.id);
  return { mutedOrderIds: sorted.filter(item => item.muted).map(item => item.id), signature: JSON.stringify(sorted) };
}

/** The history scan runs only for the first silent baseline, never for periodic recovery. */
export async function loadVoiceBaseline(scope: VoiceScope): Promise<{ mutedOrderIds: number[]; pending: VoiceCandidate[] }> {
  validateScope(scope);
  const first = await workspaceSnapshot(scope);
  const pending = await loadVoicePending(scope);
  const second = await workspaceSnapshot(scope);
  if (first.signature !== second.signature) throw changed();
  return { mutedOrderIds: second.mutedOrderIds, pending };
}

/** Socket payloads identify a read; scoped current API data alone authorizes a candidate. */
export async function loadVoiceEvent(scope: VoiceScope, event: { event?: string; payload?: unknown }): Promise<VoiceCandidate[]> {
  validateScope(scope);
  if (!event.event || !EVENTS.has(event.event)) return [];
  const payload = object(event.payload);
  if (!payload || !belongs(payload, scope)) return [];
  const order = object(payload.order);
  const evidence = object(payload.evidence);
  const command = object(payload.command);
  if ([order, evidence, command].some(item => item && !belongs(item, scope))) return [];
  const orderId = order?.id ?? evidence?.order_id ?? command?.order_id ?? payload.order_id
    ?? (event.event.startsWith("order.") ? payload.id : undefined);
  if (!id(orderId) || [evidence?.order_id, command?.order_id, payload.order_id].some(value => value != null && value !== orderId)) return [];
  invalidateDetail(scope, orderId);
  const verified = await detail(scope, orderId, true);
  const cash = cashCandidate(verified, scope);
  return canonical([...(cash ? [cash] : []), ...evidenceCandidates(verified, scope)]);
}
