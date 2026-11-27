import type { RestaurantContext } from "../types";
import type { SettingsSectionSlug } from "../types/settings";

type RoleScope = Pick<RestaurantContext, "role" | "roles"> | null | undefined;

export function hasStaffRole(scope: RoleScope, ...roles: string[]) {
  const assigned = scope?.roles ?? (scope?.role ? [scope.role] : []);
  return assigned.some(role => roles.includes(role));
}

export function staffAccess(scope: RoleScope) {
  const admin = hasStaffRole(scope, "superadmin", "owner", "manager", "administrator");
  const cashier = hasStaffRole(scope, "cashier");
  const waiter = hasStaffRole(scope, "waiter");
  const kitchen = hasStaffRole(scope, "kitchen");
  return {
    admin,
    orders: admin || cashier,
    tables: admin || cashier || waiter,
    commands: admin || cashier || kitchen,
    prepareCommands: admin || kitchen,
    availability: admin || cashier || waiter || kitchen,
    cash: admin || cashier,
    menu: admin || hasStaffRole(scope, "menu_manager"),
    reports: admin || hasStaffRole(scope, "sales_analyst"),
    team: admin || hasStaffRole(scope, "members_manager"),
    branchSettings: admin || hasStaffRole(scope, "branch_manager"),
  };
}

const branchSections: SettingsSectionSlug[] = ["sucursal", "servicios", "delivery", "zonas", "metodos-de-pago", "tiempos-de-entrega", "horarios"];

export function allowedSection(scope: RoleScope, slug: SettingsSectionSlug) {
  const access = staffAccess(scope);
  if (access.admin) return true;
  if (slug === "miembros" || slug === "seguridad") return access.team;
  return access.branchSettings && branchSections.includes(slug);
}

export function posRoutes(context: RestaurantContext | null) {
  const access = staffAccess(context);
  const modules = context?.business.modules;
  const generalOrders = Boolean(modules?.pos && access.orders);
  const tables = Boolean(modules?.pos && modules?.tables && access.tables);
  const commands = Boolean(modules?.pos && (modules?.kds || modules?.kitchen) && access.commands);
  const orders = generalOrders || tables || commands;
  const delivery = Boolean(modules?.delivery && hasStaffRole(context, "dispatcher"));
  const menu = Boolean(modules?.pos && access.menu);
  const availability = Boolean(modules?.inventory && access.availability);
  const cash = Boolean(modules?.cash && access.cash);
  const reports = Boolean(modules?.pos && access.reports);
  const settings = access.admin ? "/configuracion/general" : access.branchSettings ? "/configuracion/sucursal" : access.team ? "/configuracion/miembros" : null;
  const dashboard = reports || (availability && access.admin);
  const home = dashboard ? "/" : orders ? "/pedidos" : delivery ? "/delivery" : menu ? "/catalogo" : cash ? "/caja" : availability ? "/disponibilidad" : settings ? "/" : null;
  return { orders, generalOrders, tables, commands, delivery, menu, availability, cash, reports, settings, dashboard, home };
}
