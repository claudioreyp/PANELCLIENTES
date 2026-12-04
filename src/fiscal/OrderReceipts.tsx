import { lazy, Suspense, type ReactNode } from "react";
import { useAuth } from "../lib/auth";
import { useTenant } from "../lib/tenant";
import type { OrderDetail } from "../types";
import { canManageFiscal, canUseFiscalSales } from "./access";

const ScopedOrderReceipts = lazy(() => import("./ScopedOrderReceipts").catch(() => ({
  default: ReceiptsUnavailable,
})));
const ordinary = { print: null, history: null };

export type OrderReceiptProps = {
  order: OrderDetail;
  disabled: boolean;
  onPrint: () => void;
  children: (slots: { print: ReactNode; history: ReactNode }) => ReactNode;
};

function ReceiptsUnavailable({ children }: OrderReceiptProps) {
  return <>{children({
    print: null,
    history: <section role="alert" aria-label="Comprobantes del pedido">
      <p>No se pudieron cargar los comprobantes de este pedido.</p>
      <button type="button" className="button button-secondary" onClick={() => window.location.reload()}>
        Recargar el POS
      </button>
    </section>,
  })}</>;
}

export function OrderReceipts(props: OrderReceiptProps) {
  const authMode = localStorage.getItem("impulsa.authMode");
  if (authMode !== "device" && authMode !== "supabase") return props.children(ordinary);
  return <AuthenticatedOrderReceipts key={authMode} {...props} />;
}

function AuthenticatedOrderReceipts(props: OrderReceiptProps) {
  const { context, branch } = useTenant();
  const { user } = useAuth();
  const manager = canManageFiscal(context, branch?.id);
  if (!user || !canUseFiscalSales(context, branch?.id) || context?.business.id !== props.order.business_id || branch?.id !== props.order.branch_id) {
    return props.children(ordinary);
  }
  return <Suspense fallback={props.children(ordinary)}>
    <ScopedOrderReceipts key={`${user.id}:${context.business.id}:${branch.id}:${props.order.id}:${manager}`}
      {...props} userId={user.id} delegated={!manager} commercial={context.fiscal_commercial_enabled === true} />
  </Suspense>;
}
