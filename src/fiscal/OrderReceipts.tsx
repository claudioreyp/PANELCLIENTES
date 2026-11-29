import { lazy, Suspense, type ReactNode } from "react";
import { useAuth } from "../lib/auth";
import { useTenant } from "../lib/tenant";
import type { OrderDetail } from "../types";
import { canManageFiscal, canUseDelegatedFiscalSales } from "./access";

const ScopedOrderReceipts = lazy(() => import("./ScopedOrderReceipts"));
const ordinary = { print: null, history: null };

export type OrderReceiptProps = {
  order: OrderDetail;
  disabled: boolean;
  onPrint: () => void;
  children: (slots: { print: ReactNode; history: ReactNode }) => ReactNode;
};

export function OrderReceipts(props: OrderReceiptProps) {
  if (localStorage.getItem("impulsa.authMode") !== "device") return props.children(ordinary);
  return <DeviceOrderReceipts {...props} />;
}

function DeviceOrderReceipts(props: OrderReceiptProps) {
  const { context, branch } = useTenant();
  const { user } = useAuth();
  const manager = canManageFiscal(context, branch?.id);
  const delegated = canUseDelegatedFiscalSales(context, branch?.id);
  if (!user || (!manager && !delegated) || context?.business.id !== props.order.business_id || branch?.id !== props.order.branch_id) {
    return props.children(ordinary);
  }
  return <Suspense fallback={props.children(ordinary)}>
    <ScopedOrderReceipts key={`${user.id}:${context.business.id}:${branch.id}:${props.order.id}:${manager}`}
      {...props} userId={user.id} delegated={!manager && delegated} />
  </Suspense>;
}
