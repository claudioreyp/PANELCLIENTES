import { AgentAttentionPanel } from "../components/AgentAttentionPanel";
import { OrderDetailContent } from "../components/OrderDetailContent";
import { OrderCancellationDialog } from "../components/OrderCancellationDialog";
import { collectibleDeliveryPayment, isManualDeliveryPending, nextAction } from "../lib/order-detail-model";
import {
  ChevronRight,
  History,
} from "lucide-react";
import { useCallback, useDeferredValue, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useLocation, useSearchParams } from "react-router-dom";
import { AuditReturnLink, positiveRouteId } from "../lib/audit-navigation";
import { NewOrderDrawer } from "../components/NewOrderDrawer";
import { NewOrderPaymentModal, type NewOrderCheckoutSelection } from "../components/NewOrderPaymentModal";
import { OrderCommandEditor } from "../components/OrderCommandEditor";
import { OrderProductPicker } from "../components/OrderProductPicker";
import { TableOrderDialog } from "../components/TableOrderDialog";
import { TablesWorkspace } from "../components/TablesWorkspace";
import { HistoricalOrderContent, TableHistory } from "../components/TableHistory";
import { DigitalCommandBoard } from "../components/DigitalCommandBoard";
import { OrderListPanel } from "../components/OrderListPanel";
import { OrderEditDrawer } from "../components/OrderEditDrawer";
import { activeCommandItems, CANCEL_ALL_ITEMS_MESSAGE, orderIdentityText, isActiveOrderItem, orderClipboardText, orderServiceChannel } from "../lib/order-presentation";
import { EmptyState, ErrorState, LoadingState, Modal, Toast } from "../components/ui";
import { api } from "../lib/api";
import { requestManualPrinting } from "../lib/print-events";
import { normalizeCatalogPayload } from "../lib/catalog";
import { useBranchRealtime } from "../lib/hooks";
import { useQuery } from "../lib/query-session";
import {
  serializeOrderCart,
  type OrderCartLine,
  type OrderDraftChannel,
} from "../lib/order-builder";
import {
  loadOrderDetail,
  mergeOrderItemsMutation,
  loadOrdersWorkspace,
  resolveIdempotentIntent,
  type IdempotentIntent,
} from "../lib/orders";
import { hasStaffRole, posRoutes, staffAccess } from "../lib/staff-access";
import { useTenant } from "../lib/tenant";
import type { Catalog, KitchenTicket, Order, OrderDetail, OrderItemsMutationResponse, OrderItemRevisionOperation, OrderWorkspaceItem, RestaurantTable } from "../types";

type ToastState = { message: string; tone: "success" | "error" } | null;
type OrdersTab = "orders" | "tables" | "commands";
type TableRegister = { id: number; name: string; active?: boolean; branch_id?: number };
type CheckoutResponse = Partial<Order> & { order?: Partial<Order>; table?: RestaurantTable | null };
function isDefinitiveClientError(value: unknown) {
  if (!value || typeof value !== "object" || !("status" in value)) return false;
  const status = Number((value as { status?: unknown }).status);
  return status >= 400 && status < 500;
}
type EvidenceReviewResult = {
  notification?: {
    event_id?: string | null;
    recipient_available: boolean;
    queued: boolean;
    acknowledged: boolean;
  };
};

const PAGE_SIZE = 12;

function editableTicketItems(order: OrderDetail, ticket: KitchenTicket) {
  return activeCommandItems(order, ticket);
}

function orderChannelForPicker(channel: string): OrderDraftChannel {
  if (channel === "dine_in") return "dine_in";
  if (channel === "delivery") return "delivery";
  if (channel === "takeaway") return "takeaway";
  return "counter";
}

export function OrdersPage() {
  const [routeParams, setRouteParams] = useSearchParams();
  const routeLocation = useLocation();
  const routeOrderId = positiveRouteId(routeParams.get("order_id"));
  const { branch, context } = useTenant();
  const timezone = context?.business.timezone || "America/Lima";
  const routes = posRoutes(context);
  const access = staffAccess(context);
  const [requestedTab, setActiveTab] = useState<OrdersTab>("orders");
  const tabs = [
    { value: "orders" as const, label: "Panel de pedidos", allowed: routes.generalOrders },
    { value: "tables" as const, label: "Panel de mesas", allowed: routes.tables },
    { value: "commands" as const, label: "Comandas digitales", allowed: routes.commands },
  ].filter(tab => tab.allowed);
  const activeTab = tabs.find(tab => tab.value === requestedTab)?.value ?? tabs[0]?.value;
  const [registerChoices, setRegisterChoices] = useState<TableRegister[] | null>(null);
  const registerRequest = useRef(0);
  const [tableHistoryOpen, setTableHistoryOpen] = useState(false);
  const [historicalSelection, setHistoricalSelection] = useState(false);
  const historyTriggerRef = useRef<HTMLButtonElement>(null);
  const [cancelReasonOpen, setCancelReasonOpen] = useState(false);
  const cancellationLocked = useRef(false);
  const [search, setSearch] = useState("");
  const deferredSearch = useDeferredValue(search);
  const [page, setPage] = useState(1);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [detail, setDetail] = useState<OrderDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [detailSyncError, setDetailSyncError] = useState<string | null>(null);
  const [deliveryExpanded, setDeliveryExpanded] = useState(false);
  const [newOrderOpen, setNewOrderOpen] = useState(false);
  const [newOrderTable, setNewOrderTable] = useState<RestaurantTable | null>(null);
  const [appendProductsOpen, setAppendProductsOpen] = useState(false);
  const [editingTicket, setEditingTicket] = useState<KitchenTicket | null>(null);
  const [editingOrder, setEditingOrder] = useState<OrderDetail | null>(null);
  const [working, setWorking] = useState(false);
  const printBusy = useRef(false);
  const [toast, setToast] = useState<ToastState>(null);
  const reviewingEvidence = useRef(false);
  const advancing = useRef(false);
  const reviewIntent = useRef<IdempotentIntent | null>(null);
  useEffect(() => {
    if (!detail || !reviewIntent.current) return;
    const [, orderId, evidenceId] = reviewIntent.current.signature.split(":");
    const evidence = (detail.payment_evidences || (detail.payment_evidence ? [detail.payment_evidence] : []))
      .find(item => item.id === Number(evidenceId));
    if (detail.id === Number(orderId) && evidence && ["paid", "rejected", "superseded"].includes(evidence.status)) reviewIntent.current = null;
  }, [detail]);
  const [paymentOpen, setPaymentOpen] = useState(false);
  const [paymentRecovery, setPaymentRecovery] = useState(false);
  const [selectedTable, setSelectedTable] = useState<RestaurantTable | null>(null);
  const [tableCheckoutMode, setTableCheckoutMode] = useState(false);
  const allowedRegisterIds = context?.cash_register_ids;
  const hasCashRegister = routes.cash && (!allowedRegisterIds || allowedRegisterIds.length > 0);
  const canCollectDetail = hasCashRegister && (!detail?.checkout_register_id || !allowedRegisterIds || allowedRegisterIds.includes(detail.checkout_register_id));
  const [transferOpen, setTransferOpen] = useState(false);
  const [transferTables, setTransferTables] = useState<RestaurantTable[]>([]);
  const [transferLoading, setTransferLoading] = useState(false);
  const selectedIdRef = useRef<number | null>(selectedId);
  const branchIdRef = useRef<number | undefined>(branch?.id);
  const mounted = useRef(true);
  const branchScopeRef = useRef({ id: branch?.id });
  // A callback belongs to one visit, not a later return to the same branch.
  if (branchScopeRef.current.id !== branch?.id) branchScopeRef.current = { id: branch?.id };
  const branchScope = branchScopeRef.current;
  const isCurrentBranch = useCallback(() => mounted.current && branchScopeRef.current === branchScope, [branchScope]);
  const detailRequest = useRef(0);
  const detailRef = useRef<OrderDetail | null>(detail);
  detailRef.current = detail;
  const canEditOrders = access.orders;
  const confirmIntent = useRef<IdempotentIntent | null>(null);
  const appendIntent = useRef<IdempotentIntent | null>(null);
  const revisionIntent = useRef<IdempotentIntent | null>(null);
  const checkoutIntent = useRef<IdempotentIntent | null>(null);
  const reopenCheckoutIntent = useRef<IdempotentIntent | null>(null);
  const tablePaymentIntent = useRef<IdempotentIntent | null>(null);
  const paymentIntents = useRef(new Map<string, string>());
  const deliveryPaymentTarget = useRef<{ orderId: number; branchId: number; requestId: string; amount: number; intent?: IdempotentIntent } | null>(null);
  const deliveryPaymentProcessing = useRef(false);
  const openTableIntents = useRef(new Map<number, IdempotentIntent>());
  selectedIdRef.current = selectedId;
  branchIdRef.current = branch?.id;

  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  function isCurrentSelection(order: Pick<Order, "id" | "branch_id">) {
    return isCurrentBranch() && branchIdRef.current === order.branch_id && selectedIdRef.current === order.id;
  }

  const workspace = useQuery(["orders", branch?.id, deferredSearch, page, timezone], async () => {
    if (!branch) throw new Error("Selecciona una sucursal");
    return loadOrdersWorkspace({
      branchId: branch.id,
      period: "all",
      search: deferredSearch,
      page,
      pageSize: PAGE_SIZE,
      timezone,
    });
  }, 15000, activeTab === "orders");

  const catalogResource = useQuery(["catalog", branch?.id], async () => {
    if (!branch) throw new Error("Selecciona una sucursal");
    return normalizeCatalogPayload(await api<Catalog>(`/catalog?branch_id=${branch.id}`));
  }, 30000, activeTab === "orders" || activeTab === "tables");

  const refreshDetail = useCallback(async (orderId: number) => {
    if (!branch || !isCurrentBranch() || selectedIdRef.current !== orderId) return;
    const requestedBranchId = branch.id;
    const requestId = ++detailRequest.current;
    setDetailLoading(true);
    try {
      const next = await loadOrderDetail(orderId, requestedBranchId, historicalSelection || !access.orders);
      if (
        !isCurrentBranch() || requestId !== detailRequest.current
        || selectedIdRef.current !== orderId
        || branchIdRef.current !== requestedBranchId
      ) return;
      if (detailRef.current?.id === next.id && detailRef.current.version > next.version) return;
      detailRef.current = next;
      setDetail(next);
      setDetailError(null);
      setDetailSyncError(null);
    } catch (caught) {
      if (
        !isCurrentBranch() || requestId !== detailRequest.current
        || selectedIdRef.current !== orderId
        || branchIdRef.current !== requestedBranchId
      ) return;
      if (detailRef.current?.id !== orderId || detailRef.current.branch_id !== requestedBranchId) {
        setDetail(null);
        setDetailError(caught instanceof Error ? caught.message : "No se pudo abrir el pedido.");
      } else {
        setDetailSyncError(caught instanceof Error ? caught.message : "No se pudo actualizar el pedido.");
      }
    } finally {
      if (isCurrentBranch() && requestId === detailRequest.current) setDetailLoading(false);
    }
  }, [branch, isCurrentBranch, historicalSelection, access.orders]);

  useEffect(() => setPage(1), [deferredSearch, branch?.id]);

  useEffect(() => {
    setDetailSyncError(null);
    if (!selectedId) {
      detailRequest.current += 1;
      setDetail(null);
      setDetailError(null);
      setSelectedTable(null);
      setTableCheckoutMode(false);
      setRegisterChoices(null);
      setEditingTicket(null);
      setEditingOrder(null);
      setTransferOpen(false);
      return;
    }
    setDeliveryExpanded(false);
    void refreshDetail(selectedId);
  }, [refreshDetail, selectedId]);

  useLayoutEffect(() => {
    selectedIdRef.current = null;
    detailRef.current = null;
    detailRequest.current += 1;
    setSelectedId(null);
    setDetail(null);
    setDetailError(null);
    setDetailLoading(false);
    setTableHistoryOpen(false);
    setHistoricalSelection(false);
    setCancelReasonOpen(false);
    cancellationLocked.current = false;
    setSelectedTable(null);
    setTableCheckoutMode(false);
    setPaymentOpen(false);
    setNewOrderOpen(false);
    setNewOrderTable(null);
    setAppendProductsOpen(false);
    setTransferOpen(false);
    setTransferTables([]);
    setTransferLoading(false);
    setWorking(false);
    setToast(null);
    setEditingOrder(null);
    setEditingTicket(null);
  }, [branch?.id]);

  useEffect(() => {
    if (!access.orders || !routeOrderId || !branch?.id) return;
    setActiveTab("orders");
    setHistoricalSelection(false);
    setSelectedTable(null);
    selectedIdRef.current = routeOrderId;
    setSelectedId(routeOrderId);
  }, [routeOrderId, branch?.id, access.orders]);

  useEffect(() => {
    confirmIntent.current = null;
    appendIntent.current = null;
    revisionIntent.current = null;
    checkoutIntent.current = null;
    reopenCheckoutIntent.current = null;
    tablePaymentIntent.current = null;
    paymentIntents.current.clear();
    deliveryPaymentTarget.current = null;
    deliveryPaymentProcessing.current = false;
    setPaymentRecovery(false);
  }, [selectedId, branch?.id]);

  useEffect(() => {
    if (!selectedTable || !detail || detail.id !== selectedId) return;
    setTableCheckoutMode(Boolean(detail.checkout_started_at && !detail.table_released_at));
  }, [detail, selectedId, selectedTable]);

  useBranchRealtime(activeTab === "commands" || !activeTab ? undefined : branch?.id, () => {
    if (activeTab === "orders") void workspace.refresh();
    if (selectedId) void refreshDetail(selectedId);
  });

  const selectedEvidence = detail?.payment_evidence || null;
  async function refreshOrder(orderId = selectedId) {
    if (!isCurrentBranch()) return;
    if (access.orders) await workspace.refresh();
    if (isCurrentBranch() && orderId) await refreshDetail(orderId);
  }

  async function advance(order: OrderDetail) {
    if (!isCurrentSelection(order) || advancing.current) return;
    const action = nextAction(order);
    if (!action || action.disabledReason) return;
    let courierCollection: { delivery_collection: "courier_pending"; reason: string } | undefined;
    if (action.requiresCourierCollection) {
      const mayConfirm = access.orders || hasStaffRole(context, "dispatcher");
      if (!mayConfirm) return;
      if (!window.confirm("¿Confirmas que el cliente pagó al repartidor? El pedido se marcará entregado; el cobro seguirá pendiente de ingresar en caja. Esta acción no registra un pago.")) return;
      courierCollection = { delivery_collection: "courier_pending", reason: "Cliente pagó al repartidor; cobro pendiente de ingresar en caja, confirmado desde el POS." };
    }
    advancing.current = true;
    setWorking(true);
    try {
      if (action.kind === "kitchen") {
        const body = JSON.stringify({ expected_version: order.version });
        confirmIntent.current = resolveIdempotentIntent(confirmIntent.current, `${order.id}:confirm:${order.version}`, body);
        await api(`/orders/${order.id}/confirm-and-send`, { method: "POST", idempotencyKey: confirmIntent.current.key, body: confirmIntent.current.body });
        if (!isCurrentSelection(order)) return;
        confirmIntent.current = null;
      } else {
        await api(`/orders/${order.id}/transition`, {
          method: "POST",
          body: JSON.stringify({ status: action.kind, expected_version: order.version, ...courierCollection }),
        });
      }
      await refreshOrder(order.id);
      if (!isCurrentSelection(order)) return;
      setToast({ message: `${action.label}: operación completada.`, tone: "success" });
    } catch (caught) {
      if (!isCurrentSelection(order)) return;
      if (isDefinitiveClientError(caught)) confirmIntent.current = null;
      setToast({ message: caught instanceof Error ? caught.message : "No se pudo actualizar el pedido.", tone: "error" });
    } finally {
      advancing.current = false;
      if (isCurrentSelection(order)) setWorking(false);
    }
  }

  async function appendProducts(lines: OrderCartLine[]) {
    if (!detail || !isCurrentSelection(detail) || !lines.length) return;
    setWorking(true);
    let appendCompleted = false;
    try {
      const items = serializeOrderCart(lines);
      const signature = `${detail.id}:append:${JSON.stringify(items)}`;
      appendIntent.current = resolveIdempotentIntent(
        appendIntent.current,
        signature,
        JSON.stringify({ expected_version: detail.version, items }),
      );
      let response = await api<OrderItemsMutationResponse>(`/orders/${detail.id}/item-batches`, {
        method: "POST",
        idempotencyKey: appendIntent.current.key,
        body: appendIntent.current.body,
      });
      if (!isCurrentSelection(detail)) return;
      appendCompleted = true;

      const shouldSendToKitchen = ["draft", "pending_confirmation"].includes(detail.status);
      if (shouldSendToKitchen) {
        const expectedVersion = Number(response.order?.version || detail.version + 1);
        const body = JSON.stringify({ expected_version: expectedVersion });
        confirmIntent.current = resolveIdempotentIntent(confirmIntent.current, `${detail.id}:confirm:${expectedVersion}`, body);
        response = await api<OrderItemsMutationResponse>(`/orders/${detail.id}/confirm-and-send`, {
          method: "POST",
          idempotencyKey: confirmIntent.current.key,
          body: confirmIntent.current.body,
        });
        if (!isCurrentSelection(detail)) return;
        confirmIntent.current = null;
      }

      if (!applyItemsResponse(response)) return;
      appendIntent.current = null;
      setAppendProductsOpen(false);
      setToast({ message: shouldSendToKitchen ? "Productos agregados y comanda enviada a cocina." : "Productos agregados y nueva comanda generada.", tone: "success" });
      void refreshOrder(detail.id).catch(() => undefined);
    } catch (caught) {
      if (!isCurrentSelection(detail)) return;
      if (isDefinitiveClientError(caught) && !appendCompleted) appendIntent.current = null;
      setToast({ message: caught instanceof Error ? caught.message : "No se pudieron agregar los productos.", tone: "error" });
    } finally {
      if (isCurrentSelection(detail)) setWorking(false);
    }
  }

  function openTicketEditor(ticket: KitchenTicket) {
    if (!detail) return;
    const editableItems = activeCommandItems(detail, ticket);
    if (!editableItems.length) {
      setToast({ message: "Esta comanda ya no tiene productos activos para editar.", tone: "error" });
      return;
    }
    setToast(null);
    setEditingTicket(ticket);
  }

  function applyItemsResponse(response: OrderItemsMutationResponse) {
    const current = detailRef.current;
    if (!current || !isCurrentSelection(response.order)) return false;
    detailRequest.current += 1;
    const updated = mergeOrderItemsMutation(current, response);
    detailRef.current = updated;
    setDetail(updated);
    setDetailError(null);
    setDetailLoading(false);
    return true;
  }

  async function saveItemRevisions(operations: OrderItemRevisionOperation[]) {
    if (!detail || !isCurrentSelection(detail) || !editingTicket || !operations.length) return;
    const cancelled = new Set(operations.filter((operation) => operation.type === "cancel").map((operation) => operation.item_id));
    if (!detail.items.some((item) => isActiveOrderItem(item) && !cancelled.has(item.id))) {
      setToast({ message: CANCEL_ALL_ITEMS_MESSAGE, tone: "error" });
      return;
    }
    setWorking(true);
    try {
      const body = JSON.stringify({ operations, expected_version: detail.version });
      const signature = `${detail.id}:revision:${JSON.stringify(operations)}`;
      revisionIntent.current = resolveIdempotentIntent(revisionIntent.current, signature, body);
      const response = await api<OrderItemsMutationResponse>(`/orders/${detail.id}/item-revisions`, {
        method: "POST",
        idempotencyKey: revisionIntent.current.key,
        body: revisionIntent.current.body,
      });
      if (!applyItemsResponse(response)) return;
      revisionIntent.current = null;
      setEditingTicket(null);
      setToast({ message: response.created_ticket_ids?.length ? "Corrección enviada en una nueva comanda." : "Comanda actualizada en cocina.", tone: "success" });
      void refreshOrder(detail.id).catch(() => undefined);
    } catch (caught) {
      if (!isCurrentSelection(detail)) return;
      if (isDefinitiveClientError(caught)) revisionIntent.current = null;
      setToast({ message: caught instanceof Error ? caught.message : "No se pudieron guardar las correcciones.", tone: "error" });
    } finally {
      if (isCurrentSelection(detail)) setWorking(false);
    }
  }

  function applyCheckoutResponse(response: CheckoutResponse, target: OrderDetail, checkoutMode: boolean) {
    if (!isCurrentSelection(target)) return false;
    const current = detailRef.current;
    const saved = response.order ?? response;
    if (!current || current.id !== target.id || current.branch_id !== target.branch_id
      || (saved.id != null && saved.id !== target.id)
      || (saved.branch_id != null && saved.branch_id !== target.branch_id)) return false;
    const newerRead = saved.version != null && current.version > saved.version;
    const summary = saved as Partial<OrderDetail>;
    const paid = summary.paid_amount ?? current.paid_amount;
    const updated = newerRead ? current : { ...current, ...saved, paid_amount: paid, remaining_amount: summary.remaining_amount ?? Math.max(0, (saved.total ?? current.total) - paid) };
    detailRequest.current += 1;
    detailRef.current = updated;
    setDetail(updated);
    setDetailError(null);
    setDetailLoading(false);
    setTableCheckoutMode(newerRead || saved.checkout_started_at !== undefined
      ? Boolean(updated.checkout_started_at && !updated.table_released_at)
      : checkoutMode);
    return true;
  }

  async function startTableCheckout(registerId?: number) {
    if (!detail || !isCurrentSelection(detail) || working) return;
    const request = ++registerRequest.current;
    const stillOpen = () => registerRequest.current === request && isCurrentSelection(detail);
    setWorking(true);
    try {
      if (!canCollectDetail && registerId == null) {
        const registers = await api<TableRegister[]>(`/cash/registers?branch_id=${detail.branch_id}`);
        if (!stillOpen()) return;
        const available = registers.filter(register => register.active !== false
          && (register.branch_id == null || register.branch_id === detail.branch_id)
          && (!allowedRegisterIds || allowedRegisterIds.includes(register.id)));
        if (!available.length) throw new Error("No tienes cajas activas asignadas en esta sucursal.");
        if (available.length > 1) {
          setRegisterChoices(available);
          return;
        }
        registerId = available[0].id;
      }
      const destination = registerId == null ? { defer_register: true as const } : { register_id: registerId };
      const prepared = await prepareTableCheckout(detail, destination);
      if (!stillOpen()) return;
      setRegisterChoices(null);
      if (canCollectDetail && prepared.remaining_amount <= 0) {
        await payAndReleaseTable(prepared, []);
        return;
      }
      setToast({ message: registerId ? "Cuenta enviada a caja." : "Mesa cerrada para cobro.", tone: "success" });
      void refreshOrder(detail.id);
    } catch (caught) {
      if (!stillOpen()) return;
      if (isDefinitiveClientError(caught)) { checkoutIntent.current = null; tablePaymentIntent.current = null; }
      setToast({ message: caught instanceof Error ? caught.message : "No se pudo cerrar la mesa.", tone: "error" });
    } finally {
      if (stillOpen()) setWorking(false);
    }
  }

  async function prepareTableCheckout(target: OrderDetail, destination: { register_id: number } | { defer_register: true }): Promise<OrderDetail> {
    if (target.checkout_started_at) return target;
    const registerId = "register_id" in destination ? destination.register_id : undefined;
    const body = JSON.stringify({ expected_version: target.version, ...destination });
    checkoutIntent.current = resolveIdempotentIntent(checkoutIntent.current, `${target.id}:table-checkout:start:${target.version}:${registerId ?? ""}`, body);
    const response = await api<CheckoutResponse>(`/orders/${target.id}/table-checkout/start`, {
      method: "POST", idempotencyKey: checkoutIntent.current.key, body: checkoutIntent.current.body,
    });
    const saved = response.order || response;
    if (saved.version == null || (registerId != null && saved.checkout_register_id !== registerId) || !saved.checkout_started_at || (saved.id != null && saved.id !== target.id) || (saved.branch_id != null && saved.branch_id !== target.branch_id)) throw new Error("No se pudo comprobar el cierre de esta cuenta. Actualiza el pedido antes de cobrar.");
    if (!applyCheckoutResponse(response, target, true)) throw new Error("El pedido cambió mientras cerrábamos la cuenta. Actualízalo antes de cobrar.");
    checkoutIntent.current = null;
    if (detailRef.current && detailRef.current.version > saved.version) throw new Error("El saldo de la mesa cambió mientras cerrábamos la cuenta. Revisa el importe actualizado antes de cobrar.");
    const summary = saved as Partial<OrderDetail>;
    const paid = summary.paid_amount ?? target.paid_amount;
    return { ...target, ...saved, paid_amount: paid, remaining_amount: summary.remaining_amount ?? Math.max(0, (saved.total ?? target.total) - paid) };
  }

  async function payAndReleaseTable(target: OrderDetail, payments: { method: string; amount: number; cash_session_id: number | null; note: string | null }[]) {
    const body = JSON.stringify({ expected_version: target.version, payments });
    tablePaymentIntent.current = resolveIdempotentIntent(tablePaymentIntent.current, `${target.id}:table-checkout:pay:${body}`, body);
    const result = await api<CheckoutResponse>(`/orders/${target.id}/table-checkout/pay`, {
      method: "POST", idempotencyKey: tablePaymentIntent.current.key, body: tablePaymentIntent.current.body,
    });
    if (!isCurrentSelection(target)) return;
    const saved = result.order || result;
    if (!saved.table_released_at || (saved.id != null && saved.id !== target.id) || (saved.branch_id != null && saved.branch_id !== target.branch_id)) throw new Error("No se pudo comprobar la liberación de esta mesa. Actualiza el pedido antes de reintentar.");
    tablePaymentIntent.current = null;
    setWorking(false);
    setPaymentOpen(false);
    setSelectedId(null);
    setSelectedTable(null);
    setTableCheckoutMode(false);
    setDetail(null);
    if (access.orders) void workspace.refresh();
    setToast({ message: result.table?.status === "occupied" ? "Cuenta cerrada. La mesa conserva su otra cuenta abierta." : payments.length ? "Mesa cobrada y liberada. Cocina continuará con las comandas pendientes." : "Mesa liberada. Se conservaron los pagos ya registrados.", tone: "success" });
  }

  async function reopenTableCheckout() {
    if (!detail || !isCurrentSelection(detail) || working) return;
    setWorking(true);
    try {
      const body = JSON.stringify({ expected_version: detail.version });
      reopenCheckoutIntent.current = resolveIdempotentIntent(reopenCheckoutIntent.current, `${detail.id}:table-checkout:reopen:${detail.version}`, body);
      const response = await api<CheckoutResponse>(`/orders/${detail.id}/table-checkout/reopen`, {
        method: "POST",
        idempotencyKey: reopenCheckoutIntent.current.key,
        body: reopenCheckoutIntent.current.body,
      });
      if (!applyCheckoutResponse(response, detail, false)) return;
      reopenCheckoutIntent.current = null;
      setToast({ message: "Mesa reabierta para editar el pedido.", tone: "success" });
      void refreshOrder(detail.id);
    } catch (caught) {
      if (!isCurrentSelection(detail)) return;
      if (isDefinitiveClientError(caught)) reopenCheckoutIntent.current = null;
      setToast({ message: caught instanceof Error ? caught.message : "No se pudo reabrir la mesa.", tone: "error" });
    } finally {
      if (isCurrentSelection(detail)) setWorking(false);
    }
  }

  async function reviewEvidence(approve: boolean, selected = selectedEvidence || undefined, financialReview?: import("../types").EvidenceReviewDetails) {
    if (!canCollectDetail || !detail || !isCurrentSelection(detail) || !selected || reviewingEvidence.current) return;
    if (approve && (selected.requires_financial_review || financialReview?.allocation) && (!financialReview?.note.trim() || !(financialReview.confirmed_amount > 0))) return;
    const signature = `${detail.branch_id}:${detail.id}:${selected.id}:${approve}:${JSON.stringify(financialReview || null)}`;
    if (reviewIntent.current && reviewIntent.current.signature !== signature) {
      setToast({ message: "Hay una revisión sin confirmar. Reintenta con el mismo comprobante, importe y nota antes de registrar otra.", tone: "error" });
      return;
    }
    const request = detail.payment_requests?.find((item) => item.id === selected.payment_request_id);
    const kitchenAlreadyReleased = ["agent", "n8n", "whatsapp", "whatsapp_agent"].includes(detail.source || "")
      && Boolean(detail.sent_to_kitchen_at || detail.kitchen_tickets?.length);
    const question = approve && financialReview?.allocation
      ? `¿Confirmas que verificaste S/ ${financialReview.confirmed_amount.toFixed(2)} y que el comprobante cubre ${financialReview.allocation === "original" ? "los productos; el envío seguirá pendiente" : "los productos y el envío"}? Se registrará un solo pago y se conservará el historial de la corrección.${kitchenAlreadyReleased ? " El pedido conserva su estado actual." : " El pedido pasará a cocina."}`
      : approve && selected.requires_financial_review
      ? `¿Confirmas que verificaste el importe real de S/ ${financialReview!.confirmed_amount.toFixed(2)} frente al total actual de S/ ${detail.total.toFixed(2)}? Se conservará cualquier saldo o exceso para revisión; no se devuelve dinero automáticamente.`
      : approve
      ? request?.purpose === "delivery" ? "¿Confirmas que el comprobante cubre el costo de envío? No se enviarán productos a cocina."
        : request ? "¿Confirmas el pago del extra? Solo los productos adicionales pasarán a cocina."
          : kitchenAlreadyReleased ? "¿Confirmas que el monto y los datos del comprobante son correctos? Se aprobará el pago; el pedido conserva su estado actual."
            : "¿Confirmas que el monto y los datos del comprobante son correctos? El pedido pasará a cocina."
      : request ? "¿Rechazar este comprobante adicional? El pedido original y sus pagos se conservan."
        : kitchenAlreadyReleased ? "¿Rechazar este comprobante? El pedido conserva su estado y su pago sigue pendiente."
          : detail.payment_requests?.length ? "¿Rechazar el comprobante original? Las adiciones quedarán pendientes de revisión, sin enviarse a cocina."
            : "¿Rechazar este comprobante? El pedido se cancelará y el stock reservado será revertido.";
    if (!window.confirm(question)) return;
    reviewIntent.current = resolveIdempotentIntent(reviewIntent.current, signature, JSON.stringify({ approve, expected_version: detail.version, ...(approve && (selected.requires_financial_review || financialReview?.allocation) ? financialReview : {}) }));
    reviewingEvidence.current = true;
    setWorking(true);
    try {
      const result = await api<EvidenceReviewResult>(`/payment-evidence/${selected.id}/review`, {
        method: "POST", idempotencyKey: reviewIntent.current.key, body: reviewIntent.current.body,
      });
      reviewIntent.current = null;
      if (!isCurrentSelection(detail)) return;
      const message = approve
        ? financialReview?.allocation ? "Aplicación corregida y pago aprobado."
          : request?.purpose === "delivery" ? "Pago del envío aprobado."
          : request ? "Pago aprobado y adición enviada a cocina."
            : kitchenAlreadyReleased ? "Pago aprobado. El pedido conserva su estado actual."
              : "Pago aprobado y pedido enviado a preparación."
        : request ? "Comprobante adicional rechazado. El pedido original se conserva."
          : kitchenAlreadyReleased ? "Comprobante rechazado. El pedido conserva su estado y el pago sigue pendiente."
            : detail.payment_requests?.length ? "Comprobante original rechazado. Revisa las adiciones pendientes."
              : "Comprobante rechazado y stock liberado.";
      setToast({ message: message + (approve && result.notification?.queued ? " Aviso al cliente en cola." : ""), tone: "success" });
      void refreshOrder(detail.id);
    } catch (caught) {
      if (!isCurrentSelection(detail)) return;
      if (isDefinitiveClientError(caught)) reviewIntent.current = null;
      setToast({ message: caught instanceof Error ? caught.message : "No se pudo revisar el comprobante.", tone: "error" });
    } finally {
      reviewingEvidence.current = false;
      if (isCurrentSelection(detail)) setWorking(false);
    }
  }

  function cancelOrder(order: OrderDetail) {
    if (!isCurrentSelection(order)) return;
    setCancelReasonOpen(true);
  }

  const cancellationLockChanged = useCallback((locked: boolean) => {
    if (!isCurrentBranch()) return;
    cancellationLocked.current = locked;
    setWorking(locked);
  }, [isCurrentBranch]);

  function finishCancellation(saved: OrderDetail) {
    if (!isCurrentSelection(saved)) return;
    setCancelReasonOpen(false);
    cancellationLocked.current = false;
    setWorking(false);
    detailRef.current = saved;
    setDetail(saved);
    workspace.setData((current) => current ? { ...current, items: current.items.map((item) => item.id === saved.id ? { ...item, status: saved.status, payment_status: saved.payment_status, financial_summary: saved.financial_summary, version: saved.version, total: saved.total, requires_review: false } : item) } : current);
    if (selectedTable) {
      setSelectedId(null);
      setSelectedTable(null);
      setTableCheckoutMode(false);
      setRegisterChoices(null);
    } else {
      void refreshDetail(saved.id);
    }
    if (access.orders) void workspace.refresh();
    setToast({ message: saved.financial_summary?.refunded ? "Pedido cancelado y reembolso registrado." : "Pedido cancelado y stock revertido.", tone: "success" });
  }

  function openPayment() {
    if (!canCollectDetail || !branch || !detail || !isCurrentSelection(detail)) return;
    if (isManualDeliveryPending(detail)) { setToast({ message: "Agrega un costo de envío para poder cobrar.", tone: "error" }); return; }
    const delivery = collectibleDeliveryPayment(detail);
    deliveryPaymentTarget.current = delivery ? { orderId: detail.id, branchId: detail.branch_id, requestId: delivery.id, amount: delivery.amount } : null;
    setPaymentRecovery(false);
    setToast(null);
    setPaymentOpen(true);
  }

  async function createPayment(selection: NewOrderCheckoutSelection) {
    if (!canCollectDetail || !detail || !isCurrentSelection(detail) || selection.deferPayment || working || deliveryPaymentProcessing.current) return;
    if (isManualDeliveryPending(detail)) { setToast({ message: "Agrega un costo de envío para poder cobrar.", tone: "error" }); return; }
    const orderId = detail.id;
    const deliveryTarget = deliveryPaymentTarget.current;
    const isTablePayment = detail.channel === "dine_in" && Boolean(detail.table_id) && !detail.table_released_at;
    const shouldSendToKitchen = ["draft", "pending_confirmation"].includes(detail.status);
    setWorking(true);
    try {
      if (deliveryTarget) {
        if (deliveryTarget.orderId !== orderId || deliveryTarget.branchId !== detail.branch_id) return;
        if (!deliveryTarget.intent) {
          const current = collectibleDeliveryPayment(detail);
          const payment = selection.plan.payments[0];
          if (!current || current.id !== deliveryTarget.requestId || current.amount !== deliveryTarget.amount
            || selection.plan.payments.length !== 1 || !payment || !["cash", "yape"].includes(payment.method)
            || Math.abs(payment.amount - deliveryTarget.amount) >= 0.005) {
            setToast({ message: "Actualiza el pedido antes de cobrar el saldo del envío con efectivo o Yape.", tone: "error" });
            return;
          }
          const note = payment.method === "cash" && payment.cashReceived != null
            ? `Cobro del envío recibido del repartidor. Efectivo recibido: ${payment.cashReceived.toFixed(2)} PEN. Cambio: ${selection.plan.change.toFixed(2)} PEN.`
            : "Cobro del envío verificado e ingresado en caja.";
          deliveryTarget.intent = resolveIdempotentIntent(null, `${orderId}:delivery:${current.id}`, JSON.stringify({
            method: payment.method, amount: payment.amount, register_id: selection.registerId, cash_session_id: payment.cashSessionId || null,
            note, expected_version: detail.version, payment_request_id: current.id,
          }));
        }
        deliveryPaymentProcessing.current = true;
        await api(`/orders/${orderId}/payments`, { method: "POST", idempotencyKey: deliveryTarget.intent.key, body: deliveryTarget.intent.body });
        if (!isCurrentSelection(detail)) return;
        deliveryPaymentTarget.current = null;
        setPaymentRecovery(false);
        setPaymentOpen(false);
        await refreshOrder(orderId);
        if (isCurrentSelection(detail)) setToast({ message: "Cobro del envío registrado en caja.", tone: "success" });
        return;
      }
      if (isTablePayment) {
        if (selection.registerId == null) throw new Error("Selecciona una caja disponible para cobrar la mesa.");
        let target = detail;
        if (shouldSendToKitchen) {
          const body = JSON.stringify({ expected_version: target.version });
          confirmIntent.current = resolveIdempotentIntent(confirmIntent.current, `${orderId}:confirm`, body);
          const result = await api<CheckoutResponse>(`/orders/${orderId}/confirm-and-send`, { method: "POST", idempotencyKey: confirmIntent.current.key, body: confirmIntent.current.body });
          if (!isCurrentSelection(detail)) return;
          const saved = result.order || result;
          if (saved.version == null || (saved.id != null && saved.id !== detail.id) || (saved.branch_id != null && saved.branch_id !== detail.branch_id)) throw new Error("Actualiza este pedido para comprobar el envío a cocina antes de cobrar.");
          target = { ...target, ...saved };
          confirmIntent.current = null;
        }
        target = await prepareTableCheckout(target, { register_id: selection.registerId });
        if (!isCurrentSelection(detail)) return;
        const payments = selection.plan.payments.map((payment) => ({
          method: payment.method,
          amount: payment.amount,
          register_id: selection.registerId, cash_session_id: payment.cashSessionId || null,
          note: payment.method === "cash" && payment.cashReceived != null
            ? `Efectivo recibido: ${payment.cashReceived.toFixed(2)} PEN. Cambio: ${selection.plan.change.toFixed(2)} PEN.`
            : null,
        }));
        await payAndReleaseTable(target, payments);
        if (isCurrentSelection(detail)) setWorking(false);
        return;
      }

      let expectedVersion = detail.version;
      for (const payment of selection.plan.payments) {
        const note = payment.method === "cash" && payment.cashReceived != null
          ? `Efectivo recibido: ${payment.cashReceived.toFixed(2)} PEN. Cambio: ${selection.plan.change.toFixed(2)} PEN.`
          : undefined;
        const body = JSON.stringify({
          method: payment.method,
          amount: payment.amount,
          register_id: selection.registerId, cash_session_id: payment.cashSessionId || null,
          note,
          expected_version: expectedVersion,
        });
        const signature = `${orderId}:payment:${body}`;
        let idempotencyKey = paymentIntents.current.get(signature);
        if (!idempotencyKey) {
          idempotencyKey = crypto.randomUUID();
          paymentIntents.current.set(signature, idempotencyKey);
        }
        const response = await api<{ order?: { version?: number } }>(`/orders/${orderId}/payments`, {
          method: "POST",
          idempotencyKey,
          body,
        });
        if (!isCurrentSelection(detail)) return;
        expectedVersion = Number(response.order?.version || expectedVersion + 1);
      }

      if (shouldSendToKitchen) {
        const body = JSON.stringify({ expected_version: expectedVersion });
        confirmIntent.current = resolveIdempotentIntent(confirmIntent.current, `${orderId}:confirm`, body);
        await api(`/orders/${orderId}/confirm-and-send`, {
          method: "POST",
          idempotencyKey: confirmIntent.current.key,
          body: confirmIntent.current.body,
        });
        if (!isCurrentSelection(detail)) return;
        confirmIntent.current = null;
      }

      paymentIntents.current.clear();
      setPaymentOpen(false);
      await refreshOrder(orderId);
      if (!isCurrentSelection(detail)) return;
      setToast({ message: shouldSendToKitchen ? "Pago registrado y pedido enviado a cocina." : "Pago registrado correctamente.", tone: "success" });
    } catch (caught) {
      if (!isCurrentSelection(detail)) return;
      if (deliveryTarget?.intent && deliveryPaymentTarget.current === deliveryTarget && !isDefinitiveClientError(caught)) {
        setPaymentRecovery(true);
        setToast({ message: "No pudimos confirmar el cobro. Reintenta la confirmación para recuperar el mismo pago sin duplicarlo.", tone: "error" });
        return;
      }
      deliveryPaymentTarget.current = null;
      setPaymentRecovery(false);
      if (isDefinitiveClientError(caught)) {
        paymentIntents.current.clear();
        confirmIntent.current = null;
        if (isTablePayment) { tablePaymentIntent.current = null; checkoutIntent.current = null; }
      }
      setPaymentOpen(false);
      await refreshOrder(orderId);
      if (!isCurrentSelection(detail)) return;
      setToast({
        message: isTablePayment
          ? caught instanceof Error ? caught.message : "No se pudo cobrar y liberar la mesa."
          : shouldSendToKitchen
          ? "No pudimos completar toda la operación. Revisa el pago y el estado de cocina antes de reintentar."
          : caught instanceof Error ? caught.message : "No se pudo registrar el pago.",
        tone: "error",
      });
    } finally {
      if (isCurrentSelection(detail)) {
        deliveryPaymentProcessing.current = false;
        setWorking(false);
      }
    }
  }

  const data = workspace.data?.branch_id === branch?.id ? workspace.data : null;

  function openOrder(order: OrderWorkspaceItem, historical = false) {
    setHistoricalSelection(historical);
    setSelectedTable(null);
    setTableCheckoutMode(false);
    setDetail(null);
    setDetailError(null);
    setSelectedId(order.id);
  }

  async function openTableOrder(table: RestaurantTable) {
    if (!branch || !isCurrentBranch() || table.branch_id !== branch.id) throw new Error("Selecciona una sucursal antes de abrir la mesa.");
    const payload = JSON.stringify({
      branch_id: branch.id,
      channel: "dine_in",
      table_id: table.id,
      customer_name: null,
      customer_phone: null,
      delivery_address: null,
      delivery_fee: 0,
      discount: 0,
      notes: null,
      items: [],
    });
    const intent = resolveIdempotentIntent(
      openTableIntents.current.get(table.id) || null,
      `${branch.id}:table:${table.id}:open`,
      payload,
    );
    openTableIntents.current.set(table.id, intent);
    try {
      const order = await api<{ id: number }>("/orders", {
        method: "POST",
        idempotencyKey: intent.key,
        body: intent.body,
      });
      if (!isCurrentBranch()) return;
      openTableIntents.current.delete(table.id);
      setSelectedTable({ ...table, status: "occupied", active_order_id: order.id });
      setTableCheckoutMode(false);
      setRegisterChoices(null);
      setDetail(null);
      setDetailError(null);
      setSelectedId(order.id);
      if (access.orders) void workspace.refresh();
    } catch (caught) {
      if (!isCurrentBranch()) return;
      if (isDefinitiveClientError(caught)) openTableIntents.current.delete(table.id);
      throw caught;
    }
  }

  function openExistingTableOrder(orderId: number, table: RestaurantTable) {
    if (!isCurrentBranch() || table.branch_id !== branch?.id) return;
    setSelectedTable(table);
    setTableCheckoutMode(false);
    setDetail(null);
    setDetailError(null);
    setSelectedId(orderId);
  }

  function closeSelectedOrder() {
    if (cancellationLocked.current) return;
    registerRequest.current += 1;
    if (routeParams.has("order_id")) {
      const next = new URLSearchParams(routeParams);
      next.delete("order_id");
      setRouteParams(next, { replace: true, state: routeLocation.state });
    }
    selectedIdRef.current = null;
    setWorking(false);
    setSelectedId(null);
    setSelectedTable(null);
    setHistoricalSelection(false);
    setCancelReasonOpen(false);
    setTableCheckoutMode(false);
    setEditingTicket(null);
    setAppendProductsOpen(false);
    setTransferOpen(false);
  }

  async function printOrderDocument(ticket?: KitchenTicket) {
    if (!detail || !isCurrentSelection(detail) || working || printBusy.current) return;
    const target = detail;
    printBusy.current = true;
    setWorking(true);
    try {
      await requestManualPrinting({ orderId: target.id, branchId: target.branch_id, orderVersion: target.version, ticketId: ticket?.id, ticketVersion: ticket?.version });
    } catch (caught) {
      if (!isCurrentSelection(target)) return;
      setToast({ message: caught instanceof Error ? caught.message : "No se pudo imprimir el documento.", tone: "error" });
    } finally {
      printBusy.current = false;
      if (isCurrentSelection(target)) setWorking(false);
    }
  }

  async function copyOrder() {
    if (!detail || !isCurrentSelection(detail)) return;
    try {
      await navigator.clipboard.writeText(orderClipboardText(detail));
      if (!isCurrentSelection(detail)) return;
      setToast({ message: "Resumen del pedido copiado.", tone: "success" });
    } catch {
      if (!isCurrentSelection(detail)) return;
      setToast({ message: "El navegador no permitió copiar el resumen. Habilita el permiso del portapapeles e inténtalo nuevamente.", tone: "error" });
    }
  }

  function finishOrderEdit(saved: Order) {
    if (!isCurrentSelection(saved)) return;
    detailRequest.current += 1;
    setDetail((current) => current?.id === saved.id && current.version <= saved.version ? { ...current, ...saved, remaining_amount: Math.max(0, saved.total - current.paid_amount) } : current);
    setDetailError(null);
    setDetailLoading(false);
    setEditingOrder(null);
    setToast({ message: "Cambios del pedido guardados.", tone: "success" });
    if (access.orders) void workspace.refresh();
    void loadOrderDetail(saved.id, saved.branch_id).then((fresh) => {
      if (!isCurrentSelection(saved)) return;
      setDetail((current) => current?.id === fresh.id && current.version <= fresh.version ? fresh : current);
    }).catch(() => { /* A confirmed edit remains successful when the refresh is unavailable. */ });
  }

  async function openTransfer() {
    if (!branch || !detail || !isCurrentSelection(detail)) return;
    setTransferOpen(true);
    setTransferLoading(true);
    try {
      const tables = await api<RestaurantTable[]>(`/tables?branch_id=${branch.id}`);
      if (!isCurrentSelection(detail)) return;
      setTransferTables(tables.filter((table) => table.id !== selectedTable?.id && table.status === "available" && table.active_order_id == null));
    } catch (caught) {
      if (!isCurrentSelection(detail)) return;
      setTransferOpen(false);
      setToast({ message: caught instanceof Error ? caught.message : "No se pudieron consultar las mesas disponibles.", tone: "error" });
    } finally {
      if (isCurrentSelection(detail)) setTransferLoading(false);
    }
  }

  async function transferOrder(target: RestaurantTable) {
    if (!detail || !isCurrentSelection(detail) || target.branch_id !== detail.branch_id) return;
    setWorking(true);
    try {
      await api(`/orders/${detail.id}`, {
        method: "PATCH",
        body: JSON.stringify({ table_id: target.id, expected_version: detail.version }),
      });
      if (!isCurrentSelection(detail)) return;
      setSelectedTable({ ...target, status: "occupied", active_order_id: detail.id });
      setTransferOpen(false);
      await refreshOrder(detail.id);
      if (!isCurrentSelection(detail)) return;
      setToast({ message: `Pedido transferido a ${target.name}.`, tone: "success" });
    } catch (caught) {
      if (!isCurrentSelection(detail)) return;
      setToast({ message: caught instanceof Error ? caught.message : "No se pudo transferir el pedido.", tone: "error" });
    } finally {
      if (isCurrentSelection(detail)) setWorking(false);
    }
  }

  function openNewOrder(table: RestaurantTable | null = null) {
    if (!catalogResource.data) {
      setToast({ message: "El menú todavía se está cargando. Inténtalo nuevamente en unos segundos.", tone: "error" });
      return;
    }
    setNewOrderTable(table);
    setNewOrderOpen(true);
  }

  return (
    <div className="orders-page">
      <h1 className="orders-heading">Pedidos</h1>

      <nav className="orders-tabs" role="tablist" aria-label="Secciones de pedidos">{tabs.map((tab) => <button key={tab.value} type="button" role="tab" id={`orders-tab-${tab.value}`} aria-controls={`orders-panel-${tab.value}`} aria-selected={activeTab === tab.value} tabIndex={activeTab === tab.value ? 0 : -1} className={activeTab === tab.value ? "active" : ""} onClick={() => setActiveTab(tab.value)} onKeyDown={(event) => { if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return; event.preventDefault(); const buttons = Array.from(event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>("[role='tab']") || []); const current = buttons.indexOf(event.currentTarget); const next = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1 : (current + (event.key === "ArrowRight" ? 1 : -1) + buttons.length) % buttons.length; buttons[next]?.focus(); buttons[next]?.click(); }}>{tab.label}</button>)}</nav>

      {activeTab === "orders" && <div id="orders-panel-orders" role="tabpanel" aria-labelledby="orders-tab-orders" className="orders-tab-panel">
        {!selectedId && <AuditReturnLink />}
        <AgentAttentionPanel key={branch?.id} onOpenOrder={id => { setHistoricalSelection(false); setSelectedTable(null); setSelectedId(id); }} />
        {routeParams.has("order_id") && !routeOrderId && <ErrorState message="El enlace del pedido no es válido." />}
        {workspace.error && data && <div className="orders-sync-warning" role="alert"><span>No se pudo actualizar el listado. Conservamos la última consulta. {workspace.error}</span><button className="button button-secondary" type="button" onClick={() => void workspace.refresh()}>Reintentar</button></div>}
        {workspace.loading && !data ? <LoadingState label="Abriendo pedidos..." /> : workspace.error && !data ? <ErrorState message={workspace.error} onRetry={() => void workspace.refresh()} /> : <>
          <OrderListPanel items={data?.items || []} total={data?.total || 0} reviewCount={data?.review_count || 0}
            page={data?.page || page} pageSize={PAGE_SIZE} allDates search={search}
            loading={workspace.loading} canCreate={Boolean(catalogResource.data)}
            onPage={setPage} onSearch={setSearch}
            onRefresh={() => void workspace.refresh()} onCreate={() => openNewOrder()} onOpen={openOrder} />
        </>}
      </div>}
      {activeTab === "tables" && <div id="orders-panel-tables" role="tabpanel" aria-labelledby="orders-tab-tables" className="orders-tab-panel">{access.orders && tableHistoryOpen && branch ? <TableHistory key={branch.id} branchId={branch.id} onBack={() => { setTableHistoryOpen(false); window.requestAnimationFrame(() => historyTriggerRef.current?.focus()); }} onOpen={(order) => openOrder(order, true)} /> : <>{access.orders && <div className="tables-history-actions"><button ref={historyTriggerRef} className="button button-secondary" type="button" onClick={() => setTableHistoryOpen(true)}><History aria-hidden="true" /> Ver historial</button></div>}<TablesWorkspace onStartOrder={openTableOrder} onOpenOrder={openExistingTableOrder} /></>}</div>}
      {activeTab === "commands" && <div id="orders-panel-commands" role="tabpanel" aria-labelledby="orders-tab-commands" className="orders-tab-panel"><DigitalCommandBoard branchId={branch?.id} canPrepare={access.prepareCommands} /></div>}

      {selectedId && selectedTable && !registerChoices && !paymentOpen && !transferOpen && (detail?.id === selectedId && detail.branch_id === branch?.id
        ? <TableOrderDialog canCollect={canCollectDetail} canSendBill={Boolean(context?.business.modules.cash)} order={detail} table={selectedTable} checkoutMode={tableCheckoutMode} working={working} onClose={closeSelectedOrder} onStartCheckout={() => void startTableCheckout()} onReopenCheckout={() => void reopenTableCheckout()} onAppend={() => setAppendProductsOpen(true)} onEditTicket={openTicketEditor} onPrintAccount={() => void printOrderDocument()} onPrintTicket={(ticket) => void printOrderDocument(ticket)} onPayment={openPayment} onTransfer={() => void openTransfer()} onCancel={() => void cancelOrder(detail)} />
        : <Modal title={`Cuenta de ${selectedTable.name}`} onClose={closeSelectedOrder}>{detailLoading ? <LoadingState label="Abriendo la mesa..." /> : detailError ? <ErrorState message={detailError} onRetry={() => void refreshDetail(selectedId)} /> : <LoadingState label="Sincronizando la cuenta..." />}</Modal>)}

      {registerChoices && detail && selectedTable && branch && <SendTableBill registers={registerChoices} working={working} onClose={() => { if (!working) setRegisterChoices(null); }} onSend={id => void startTableCheckout(id)} />}

      {access.orders && selectedId && !selectedTable && !paymentOpen && !editingOrder && !editingTicket && !appendProductsOpen && <Modal
        title={detail?.id === selectedId ? `Pedido ${orderIdentityText(detail)}` : "Detalle del pedido"}
        onClose={closeSelectedOrder} wide={!historicalSelection} className={historicalSelection ? "history-order-modal" : "order-detail-modal"}
      >
        <AuditReturnLink />
        {detailSyncError && <div className="orders-sync-warning" role="alert"><span>Conservamos el último detalle confirmado. {detailSyncError}</span><button className="button button-secondary" type="button" onClick={() => void refreshDetail(selectedId)}>Reintentar</button></div>}
        {detailLoading && detail?.id !== selectedId ? <LoadingState label="Cargando detalle..." />
          : detailError ? <ErrorState message={detailError} onRetry={() => void refreshDetail(selectedId)} />
            : detail?.id === selectedId && detail.branch_id === branch?.id && (historicalSelection
              ? <HistoricalOrderContent key={detail.id} order={detail} busy={working} onPrint={() => void printOrderDocument()} onPrintTicket={(ticket) => void printOrderDocument(ticket)} />
              : <OrderDetailContent allowCollection={canCollectDetail} key={detail.id} order={detail} onRefresh={() => refreshOrder(detail.id)} deliveryExpanded={deliveryExpanded} working={working} canEdit={canEditOrders} onEdit={() => setEditingOrder(detail)} onCopy={() => void copyOrder()} onEditTicket={openTicketEditor} onPrintTicket={(ticket) => void printOrderDocument(ticket)} onDeliveryToggle={() => setDeliveryExpanded((current) => !current)} onPrint={() => void printOrderDocument()} onPayment={openPayment} onReleaseTable={() => void startTableCheckout()} onAppend={() => setAppendProductsOpen(true)} onReview={reviewEvidence} onAdvance={() => void advance(detail)} onCancel={() => void cancelOrder(detail)} />)}
      </Modal>}

      {cancelReasonOpen && detail && <OrderCancellationDialog key={`${detail.business_id}:${detail.branch_id}:${detail.id}:${context?.role}`} order={detail} onClose={() => setCancelReasonOpen(false)} onLocked={cancellationLockChanged} onSaved={finishCancellation} />}

      {newOrderOpen && branch && catalogResource.data && <NewOrderDrawer canCollect={hasCashRegister} assignedRegisterIds={context?.cash_register_ids} branch={branch} catalog={catalogResource.data} initialChannel={newOrderTable ? "dine_in" : "counter"} table={newOrderTable} onClose={() => { if (!isCurrentBranch()) return; setNewOrderOpen(false); setNewOrderTable(null); }} onError={(message) => { if (isCurrentBranch()) setToast({ message, tone: "error" }); }} onCreated={(completion) => {
        if (!isCurrentBranch()) return;
        const wasTableOrder = Boolean(newOrderTable);
        setNewOrderOpen(false);
        setNewOrderTable(null);
        const messages = {
          pending_and_sent: wasTableOrder ? "Comanda enviada a cocina. La cuenta de mesa queda pendiente de pago." : "Comanda enviada a cocina. Pago pendiente.",
          paid_and_sent: "Pedido pagado y enviado a cocina.",
          payment_failed: completion.message || "El pedido se guardó, pero no se pudo completar el cobro.",
          confirmation_failed: completion.message || "El pago se registró, pero no pudimos verificar el envío a cocina.",
          total_changed: completion.message || "El total cambió. Revisa el pedido antes de cobrar.",
        };
        setToast({
          message: messages[completion.outcome],
          tone: completion.outcome === "pending_and_sent" || completion.outcome === "paid_and_sent" ? "success" : "error",
        });
        if (access.orders) void workspace.refresh();
        setSelectedId(completion.orderId);
      }} />}
      {appendProductsOpen && detail && catalogResource.data && <OrderProductPicker title={selectedTable ? `Agregar productos a ${selectedTable.name}` : "Agregar productos al pedido"} catalog={catalogResource.data} channel={orderChannelForPicker(detail.channel)} onClose={() => setAppendProductsOpen(false)} onSave={(lines) => void appendProducts(lines)} />}
      {editingTicket && detail && catalogResource.data && <OrderCommandEditor ticket={editingTicket} items={editableTicketItems(detail, editingTicket)} activeItemCount={detail.items.filter(isActiveOrderItem).length} catalog={catalogResource.data} serviceChannel={orderServiceChannel(detail)} busy={working} onClose={() => setEditingTicket(null)} onSave={(operations) => void saveItemRevisions(operations)} />}
      {editingOrder && branch && editingOrder.branch_id === branch.id && <OrderEditDrawer key={`${branch.id}:${editingOrder.id}`} order={editingOrder} branch={branch} onClose={() => setEditingOrder(null)} onSaved={finishOrderEdit} />}
      {canCollectDetail && paymentOpen && detail && branch && <NewOrderPaymentModal tableCheckout={detail.channel === "dine_in" && Boolean(detail.table_id) && !detail.table_released_at} assignedRegisterIds={context?.cash_register_ids} requiredRegisterId={detail.checkout_register_id} branch={branch} total={deliveryPaymentTarget.current?.amount ?? (detail.remaining_amount > 0 ? detail.remaining_amount : detail.total)} busy={working} allowDeferredPayment={false} allowCombinedPayment={!deliveryPaymentTarget.current} allowedMethods={deliveryPaymentTarget.current ? ["cash", "yape"] : undefined} recovering={paymentRecovery} helperText={paymentRecovery ? "El resultado está pendiente de confirmar. Reintenta para recuperar el mismo cobro." : deliveryPaymentTarget.current ? "Registra el dinero del envío recibido por caja. El pago de los productos se conserva." : detail.channel === "dine_in" && detail.table_id && !detail.table_released_at ? "Al cobrar, la mesa quedará libre de inmediato aunque cocina siga preparando sus comandas." : ["draft", "pending_confirmation"].includes(detail.status) ? "Al registrar el pago, el pedido se enviará directamente a cocina." : "El pago quedará registrado en este pedido."} onClose={() => setPaymentOpen(false)} onConfirm={(selection) => void createPayment(selection)} />}
      {transferOpen && <Modal title="Transferir pedido" className="table-transfer-modal" onClose={() => !working && setTransferOpen(false)}>{transferLoading ? <LoadingState label="Buscando mesas libres..." /> : transferTables.length ? <div className="table-transfer-options"><p>Selecciona la mesa libre que recibirá esta cuenta.</p>{transferTables.map((table) => <button key={table.id} type="button" disabled={working} onClick={() => void transferOrder(table)}><span><strong>{table.name}</strong><small>Capacidad para {table.capacity} personas</small></span><ChevronRight /></button>)}</div> : <EmptyState title="No hay mesas libres" detail="Libera otra mesa o vuelve a intentarlo cuando esté disponible." />}</Modal>}
      {toast && <Toast {...toast} durationMs={toast.tone === "success" ? 4500 : undefined} onDismiss={() => setToast(null)} />}
    </div>
  );
}


function SendTableBill({ registers, working, onClose, onSend }: {
  registers: TableRegister[];
  working: boolean;
  onClose: () => void;
  onSend: (id: number) => void;
}) {
  const [selectedId, setSelectedId] = useState<number | null>(null);
  return <Modal title="Enviar cuenta a caja" onClose={onClose}>
    <label className="cash-register-picker">Caja asignada
      <select className="pos-register-select" disabled={working} value={selectedId ?? ""} onChange={event => setSelectedId(Number(event.target.value))}>
        <option value="" disabled>Elige la caja que recibirá la cuenta</option>
        {registers.map(register => <option key={register.id} value={register.id}>{register.name}</option>)}
      </select>
    </label>
    <footer className="modal-actions"><button className="button button-secondary" disabled={working} onClick={onClose}>Cancelar</button><button className="button button-primary" disabled={working || !selectedId} onClick={() => selectedId && onSend(selectedId)}>Enviar cuenta</button></footer>
  </Modal>;
}
