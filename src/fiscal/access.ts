import { API_BASE, isLoopbackApiUrl } from "../lib/runtime";
import type { RestaurantContext } from "../types";

function fiscalScopeMatches(context: RestaurantContext | null | undefined, branchId?: number) {
  if (!branchId || !context) return false;
  if (context.fiscal_commercial_enabled !== undefined) {
    return context.fiscal_commercial_enabled && context.branches.some(item => item.id === branchId)
      && (!context.branch_ids || context.branch_ids.includes(branchId));
  }
  return context.fiscal_pilot_enabled === true && context.fiscal_pilot_branch_id === branchId;
}

export function canLinkFiscal(context: RestaurantContext | null | undefined, branchId?: number) {
  return fiscalScopeMatches(context, branchId) && context?.fiscal_link_enabled === true;
}

export function canManageFiscal(context: RestaurantContext | null | undefined, branchId?: number) {
  return fiscalScopeMatches(context, branchId) && context?.fiscal_management_enabled === true;
}

export function canUseFiscalSales(context: RestaurantContext | null | undefined, branchId?: number) {
  if (!branchId || context?.fiscal_sales_enabled !== true) return false;
  if (context.fiscal_commercial_enabled && context.fiscal_sales_branch_ids && !context.fiscal_sales_branch_ids.includes(branchId)) return false;
  if (context.fiscal_commercial_enabled !== undefined || context.fiscal_pilot_enabled !== undefined || context.fiscal_pilot_branch_id !== undefined) return fiscalScopeMatches(context, branchId);
  return isLoopbackApiUrl(window.location.origin) && isLoopbackApiUrl(API_BASE);
}
