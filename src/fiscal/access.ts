import type { RestaurantContext } from "../types";

function hasPilotAccess(context: RestaurantContext | null | undefined, branchId?: number) {
  return Boolean(context?.fiscal_pilot_enabled === true && branchId && context.fiscal_pilot_branch_id === branchId
    && localStorage.getItem("impulsa.authMode") === "device");
}

export function canManageFiscal(context: RestaurantContext | null | undefined, branchId?: number) {
  return hasPilotAccess(context, branchId)
    && [context?.role, ...(context?.roles ?? [])].some(role => role === "owner" || role === "manager");
}

export function canUseDelegatedFiscalSales(context: RestaurantContext | null | undefined, branchId?: number) {
  return hasPilotAccess(context, branchId) && context?.fiscal_sales_enabled === true
    && [context.role, ...(context.roles ?? [])].some(role => role === "cashier" || role === "waiter");
}
