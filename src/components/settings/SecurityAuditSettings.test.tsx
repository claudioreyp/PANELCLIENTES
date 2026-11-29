import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, ApiError } from "../../lib/api";
import { useBranchRealtime } from "../../lib/hooks";
import { AuditReturnLink, auditReturnPath, positiveRouteId } from "../../lib/audit-navigation";
import { SecurityAuditSettings } from "./SecurityAuditSettings";

const tenant = vi.hoisted(() => ({ branch: { id: 1 }, context: { role: "owner", business: { modules: { pos: true, cash: true } } } }));
vi.mock("../../lib/tenant", () => ({ useTenant: () => tenant }));
vi.mock("../../lib/api", async (original) => ({ ...await original<typeof import("../../lib/api")>(), api: vi.fn() }));
vi.mock("../../lib/hooks", () => ({ useBranchRealtime: vi.fn() }));

const entry = { id: 44, branch_id: 1, actor_display_name: "Equipo de prueba", action: "order.items_revised", summary: "canceló un producto de un pedido", categories: ["item_cancellation"], created_at: "2026-09-12T20:58:00" };
const detail = { id: 44, branch_id: 1, actor_name: "Equipo de prueba", occurred_at: entry.created_at, summary: entry.summary, fields: [{ label: "Folio de pedido", value: "#7" }], sections: [{ title: "Pizza", fields: [{ label: "Motivo de cancelación", value: null }, { label: "Cantidad cancelada", value: "1" }] }], target: { kind: "order", branch_id: 1, order_id: 700, label: "Pedido #CODIGO-ENTERO (#7)" } };
const list = { items: [entry], page: 2, page_size: 10, total: 15 };
function Destination() { const location = useLocation(); return <><p>{location.pathname}{location.search}</p><AuditReturnLink /></>; }
const app = (path = "/configuracion/seguridad?audit_branch_id=1&page=2&category=item_cancellation") => <MemoryRouter initialEntries={[path]}><Routes><Route path="/configuracion/seguridad" element={<SecurityAuditSettings />} /><Route path="*" element={<Destination />} /></Routes></MemoryRouter>;

function openFilter(name: "Acción" | "Miembro" | "Más filtros") {
  const toggle = screen.getByRole("button", { name: /^Filtros/ });
  if (toggle.getAttribute("aria-expanded") !== "true") fireEvent.click(toggle);
  fireEvent.click(screen.getByRole("button", { name: new RegExp(`^${name}`) }));
}

async function applyOption(name: "Acción" | "Miembro", option: string) {
  openFilter(name);
  const select = await screen.findByRole("combobox", { name });
  const choice = await within(select).findByRole<HTMLOptionElement>("option", { name: option });
  await waitFor(() => expect(select).toBeEnabled());
  fireEvent.change(select, { target: { value: choice.value } });
  fireEvent.click(screen.getByRole("button", { name: "Aplicar" }));
}

beforeEach(() => { tenant.branch = { id: 1 }; vi.mocked(api).mockImplementation(async (path) => path.includes("/audit/44") ? detail : list); });
afterEach(() => { cleanup(); vi.resetAllMocks(); });

describe("security audit consultation", () => {
  it("opens readable snapshots, follows the exact order, and restores filters, page and focus", async () => {
    render(app());
    const row = await screen.findByRole("button", { name: "Equipo de prueba canceló un producto de un pedido" });
    fireEvent.click(row);
    const modal = await screen.findByRole("dialog", { name: "Detalle de la acción" });
    expect(await within(modal).findByText("Motivo no registrado")).toBeVisible();
    expect(within(modal).getByText("Pizza")).toBeVisible();
    expect(within(modal).getByText(/3:58/)).toBeVisible();
    const link = within(modal).getByRole("link", { name: "Pedido #CODIGO-ENTERO (#7)" });
    expect(link).toHaveAttribute("href", "/pedidos?order_id=700");
    expect(link).toHaveClass("audit-navigation-link");
    fireEvent.click(link);
    expect(screen.getByText("/pedidos?order_id=700")).toBeVisible();
    fireEvent.click(screen.getByRole("link", { name: "Regresar al historial de seguridad" }));
    const restored = await screen.findByRole("button", { name: "Equipo de prueba canceló un producto de un pedido" });
    await waitFor(() => expect(restored).toHaveFocus());
    openFilter("Acción");
    expect(screen.getByRole("combobox", { name: "Acción" })).toHaveValue("item_cancellation");
    fireEvent.keyDown(screen.getByRole("combobox"), { key: "Escape" });
    expect(screen.getByText("11 - 15 de 15 acciones")).toBeVisible();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("restores row focus on Escape without losing pagination", async () => {
    render(app());
    const row = await screen.findByRole("button", { name: /canceló un producto/ });
    fireEvent.click(row);
    await screen.findByText("Pizza");
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(row).toHaveFocus();
    expect(screen.getByText("11 - 15 de 15 acciones")).toBeVisible();
  });

  it("preserves confirmed list data during a refresh failure and retries", async () => {
    render(app());
    await screen.findByRole("button", { name: /canceló un producto/ });
    vi.mocked(api).mockRejectedValueOnce(new Error("Sin conexión"));
    fireEvent.click(screen.getByRole("button", { name: "Actualizar historial" }));
    expect(await screen.findByText("Sin conexión")).toBeVisible();
    expect(screen.getByRole("button", { name: /canceló un producto/ })).toBeVisible();
    expect(screen.getByText("11 - 15 de 15 acciones")).toBeVisible();
    expect(vi.mocked(api).mock.calls.at(-1)?.[0]).toContain("page=1");
    fireEvent.click(screen.getByRole("button", { name: "Reintentar" }));
    await waitFor(() => expect(screen.queryByText("Sin conexión")).not.toBeInTheDocument());
  });

  it("keeps the detail open for retry and never uses a cross-branch target", async () => {
    vi.mocked(api).mockImplementation(async (path) => {
      if (path.includes("/audit/44")) throw new Error("No se pudo consultar");
      return list;
    });
    render(app());
    fireEvent.click(await screen.findByRole("button", { name: /canceló un producto/ }));
    await screen.findByText("No se pudo consultar");
    vi.mocked(api).mockResolvedValue({ ...detail, target: { ...detail.target, branch_id: 2 } });
    fireEvent.click(screen.getByRole("button", { name: "Reintentar" }));
    await screen.findByText("Pizza");
    expect(screen.queryByRole("link", { name: /Pedido/ })).not.toBeInTheDocument();
  });

  it("discards late detail responses when the branch changes", async () => {
    let resolve!: (value: unknown) => void;
    vi.mocked(api).mockImplementation(async (path) => path.includes("/audit/44") ? new Promise((done) => { resolve = done; }) : list);
    const view = render(app());
    fireEvent.click(await screen.findByRole("button", { name: /canceló un producto/ }));
    await screen.findByText("Consultando la acción...");
    tenant.branch = { id: 2 };
    view.rerender(app());
    await act(async () => resolve(detail));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.queryByText("Pizza")).not.toBeInTheDocument();
    expect(vi.mocked(api).mock.calls.some(([path]) => path.includes("branch_id=2"))).toBe(true);
  });

  it("applies semantic filters server-side and resets pagination", async () => {
    render(app());
    await screen.findByRole("button", { name: /canceló un producto/ });
    await applyOption("Acción", "Retiros de efectivo");
    openFilter("Más filtros");
    fireEvent.change(screen.getByLabelText("Desde"), { target: { value: "2026-09-01" } });
    fireEvent.change(screen.getByLabelText("Hasta"), { target: { value: "2026-08-31" } });
    expect(screen.getByRole("button", { name: "Aplicar" })).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Hasta"), { target: { value: "2026-09-30" } });
    fireEvent.click(screen.getByRole("button", { name: "Aplicar" }));
    await waitFor(() => expect(vi.mocked(api).mock.calls.some(([path]) =>
      path.includes("page=1") && path.includes("category=cash_withdrawal") && path.includes("from=2026-09-01") && path.includes("to=2026-09-30"))).toBe(true));
    expect(vi.mocked(api).mock.calls.every(([path]) => path.includes("critical_only=true"))).toBe(true);
  });

  it.each([["cash_discrepancy", "Cortes con diferencias"], ["refund_method_change", "Reembolsos con otro método"]])("requests the critical %s category", async (category, label) => {
    render(app());
    await screen.findByRole("button", { name: /canceló un producto/ });
    await applyOption("Acción", label);
    await waitFor(() => expect(vi.mocked(api).mock.calls.at(-1)?.[0]).toContain(`category=${category}`));
    expect(screen.getByRole("button", { name: new RegExp(`^Acción.*${label}`) })).toBeVisible();
  });

  it("finds a PIN member's cut beyond the first hundred events and retains its author on return", async () => {
    const category = "cash_discrepancy";
    const summary = "realizó un corte de caja con diferencias";
    const otherCuts = Array.from({ length: 100 }, (_, offset) => ({
      ...entry, id: 200 - offset, action: "cash.cut_created", categories: [category], summary,
      actor_id: "staff:8", actor_display_name: "Otro miembro",
    }));
    const chamoCut = { ...otherCuts[0], id: 44, actor_id: "staff:7", actor_display_name: "Usuario 03d21196" };
    const members = [
      { id: 7, first_name: "Chamo", last_name: "Chamo", active: true, branch_ids: [1], email: null },
      { id: 8, first_name: "Otro", last_name: "miembro", active: true, branch_ids: [1], email: null },
      { id: 9, first_name: "Sin", last_name: "actividad", active: true, branch_ids: [1], email: null },
    ];
    vi.mocked(api).mockImplementation(async (path) => {
      const url = new URL(path, "https://pos.example");
      expect(url.searchParams.get("branch_id")).toBe("1");
      if (url.pathname === "/settings/members") return { items: members, page: 1, page_size: 100, total: members.length };
      if (url.pathname === "/settings/audit/44") return {
        ...detail, actor_name: chamoCut.actor_display_name, summary,
        target: { kind: "cash_cut", branch_id: 1, register_id: 6, cut_id: 3741, label: "Corte #3741" },
      };
      const page = Number(url.searchParams.get("page") || 1);
      const size = Number(url.searchParams.get("page_size") || 10);
      const rows = url.searchParams.get("action") === "settings.device.pin_login" ? [] : [...otherCuts, chamoCut];
      return { items: rows.slice((page - 1) * size, page * size), total: rows.length, page, page_size: size };
    });
    render(app("/configuracion/seguridad"));
    await screen.findAllByRole("button", { name: `Otro miembro ${summary}` });
    await applyOption("Acción", "Cortes con diferencias");
    await applyOption("Miembro", "Chamo Chamo");
    const cut = await screen.findByRole("button", { name: `Chamo Chamo ${summary}` });
    expect(screen.queryByRole("button", { name: `Otro miembro ${summary}` })).not.toBeInTheDocument();
    expect(screen.getByText(/1 - 1 de 1/)).toBeVisible();
    expect(vi.mocked(api).mock.calls.some(([path]) => {
      const query = new URL(path, "https://pos.example").searchParams;
      return query.get("category") === category && query.get("page") === "2" && query.get("page_size") === "100";
    })).toBe(true);
    fireEvent.click(cut);
    const modal = screen.getByRole("dialog", { name: "Detalle de la acción" });
    expect(await within(modal).findByText("Chamo Chamo")).toBeVisible();
    fireEvent.click(within(modal).getByRole("link", { name: "Corte #3741" }));
    fireEvent.click(screen.getByRole("link", { name: "Regresar al historial de seguridad" }));
    const restored = await screen.findByRole("button", { name: `Chamo Chamo ${summary}` });
    await waitFor(() => expect(restored).toHaveFocus());
    expect(screen.queryByRole("button", { name: `Otro miembro ${summary}` })).not.toBeInTheDocument();
    await applyOption("Miembro", "Sin actividad");
    expect(await screen.findByText("Sin acciones críticas para mostrar")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Quitar filtro Miembro" }));
    expect((await screen.findAllByRole("button", { name: `Otro miembro ${summary}` })).length).toBe(10);
  });

  it("can filter an email actor using authorized audit records when the directory is denied", async () => {
    const actor = "4935df8e-7afe-447a-855c-5fabf88702b3";
    const cut = { ...entry, actor_id: actor, actor_display_name: "chamo@example.test", action: "cash.cut_created",
      summary: "realizó un corte de caja con diferencias", categories: ["cash_discrepancy"] };
    const login = { ...entry, id: 71, actor_id: actor, actor_display_name: "Chamo Chamo",
      action: "settings.device.pin_login", categories: [], payload: { staff_member_id: 7 } };
    vi.mocked(api).mockImplementation(async (path) => {
      const url = new URL(path, "https://pos.example");
      if (url.pathname === "/settings/members") throw new ApiError("Sin permiso para ver miembros", 403);
      const rows = url.searchParams.get("action") === login.action ? [login] : [cut, { ...entry, id: 45, actor_id: "staff:8" }];
      return { items: rows, page: 1, total: rows.length, page_size: Number(url.searchParams.get("page_size")) };
    });
    render(app("/configuracion/seguridad"));
    await applyOption("Miembro", "Chamo Chamo");
    expect(await screen.findByRole("button", { name: "Chamo Chamo realizó un corte de caja con diferencias" })).toBeVisible();
    expect(screen.queryByRole("button", { name: /canceló un producto/ })).not.toBeInTheDocument();
  });

  it("links a cut to a confirmed email member using that account's cancellation outside the active category", async () => {
    const actor = "9b2bf65b-12c9-4ba3-b1ef-98c82aad6c02";
    const cut = { ...entry, id: 48, actor_id: actor, actor_display_name: "Chamo Chamo", action: "cash.cut_created",
      summary: "realizó un corte de caja con diferencias", categories: ["cash_discrepancy"] };
    const cancellation = { ...entry, id: 46, actor_id: actor, actor_display_name: "chamo@example.test",
      action: "order.cancelled", summary: "canceló un pedido no pagado", categories: ["order_cancellation"] };
    const other = { ...cut, id: 45, actor_id: "staff:8", actor_display_name: "Otra persona" };
    const member = { id: 7, first_name: "Chamo", last_name: "Chamo", email: "chamo@example.test",
      email_access: true, email_status: "confirmed", branch_ids: [1], active: true };
    vi.mocked(api).mockImplementation(async (path) => {
      const url = new URL(path, "https://pos.example");
      const params = url.searchParams;
      expect(params.get("branch_id")).toBe("1");
      if (url.pathname === "/settings/members") return { items: [member], page: 1, total: 1, page_size: 100 };
      const items = [cut, cancellation, other].filter(row => (!params.get("action") || params.get("action") === row.action)
        && (!params.get("category") || row.categories.includes(params.get("category")!)));
      return { items, total: items.length, page: 1, page_size: Number(params.get("page_size")) };
    });
    render(app("/configuracion/seguridad?audit_branch_id=1&category=cash_discrepancy"));
    await screen.findByRole("button", { name: `Otra persona ${cut.summary}` });
    openFilter("Miembro");
    const select = await screen.findByRole("combobox", { name: "Miembro" });
    const choice = await within(select).findByRole<HTMLOptionElement>("option", { name: "Chamo Chamo" });
    expect(choice.value).toBe("staff:7");
    await waitFor(() => expect(select).toBeEnabled());
    fireEvent.change(select, { target: { value: choice.value } });
    fireEvent.click(screen.getByRole("button", { name: "Aplicar" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: `Otra persona ${cut.summary}` })).not.toBeInTheDocument());
    expect(await screen.findByRole("button", { name: `Chamo Chamo ${cut.summary}` })).toBeVisible();
    expect(within(screen.getByRole("region", { name: "Historial de seguridad" })).getAllByRole("button")).toHaveLength(1);
    expect(screen.queryByText(cancellation.summary)).not.toBeInTheDocument();
  });

  it("refreshes the current historical page on events and coalesces bursts during an in-flight read", async () => {
    render(app());
    await screen.findByRole("button", { name: /canceló un producto/ });
    let resolve!: (value: unknown) => void;
    vi.mocked(api).mockImplementationOnce(() => new Promise((done) => { resolve = done; }));
    const onEvent = vi.mocked(useBranchRealtime).mock.calls.at(-1)![1];
    act(() => { onEvent(); onEvent(); window.dispatchEvent(new Event("focus")); });
    await waitFor(() => expect(vi.mocked(api)).toHaveBeenCalledTimes(2));
    expect(vi.mocked(api).mock.calls.at(-1)?.[0]).toContain("page=2");
    act(() => { onEvent(); onEvent(); onEvent(); });
    await act(async () => resolve(list));
    await waitFor(() => expect(vi.mocked(api)).toHaveBeenCalledTimes(3));
    expect(screen.getByText("11 - 15 de 15 acciones")).toBeVisible();
  });

  it("defers hidden-view refresh until it becomes visible and removes listeners on unmount", async () => {
    const view = render(app());
    await screen.findByRole("button", { name: /canceló un producto/ });
    const onEvent = vi.mocked(useBranchRealtime).mock.calls.at(-1)![1];
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    act(() => { onEvent(); window.dispatchEvent(new Event("focus")); document.dispatchEvent(new Event("visibilitychange")); });
    expect(vi.mocked(api)).toHaveBeenCalledTimes(1);
    visibility.mockReturnValue("visible");
    act(() => { document.dispatchEvent(new Event("visibilitychange")); window.dispatchEvent(new Event("focus")); });
    await waitFor(() => expect(vi.mocked(api)).toHaveBeenCalledTimes(2));
    view.unmount();
    act(() => { onEvent(); window.dispatchEvent(new Event("focus")); });
    expect(vi.mocked(api)).toHaveBeenCalledTimes(2);
    visibility.mockRestore();
  });

  it("removes private confirmed rows after access is denied", async () => {
    render(app("/configuracion/seguridad"));
    await screen.findByRole("button", { name: /canceló un producto/ });
    vi.mocked(api).mockRejectedValueOnce(new ApiError("Sin permiso", 403));
    fireEvent.click(screen.getByRole("button", { name: "Actualizar historial" }));
    await screen.findByText("Sin permiso");
    expect(screen.queryByRole("button", { name: /canceló un producto/ })).not.toBeInTheDocument();
  });

  it("also clears previously loaded member options when audit access is revoked during a refresh", async () => {
    const actor = { ...entry, actor_id: "staff:8" };
    vi.mocked(api).mockImplementation(async (path) => path.startsWith("/settings/members")
      ? { items: [], page: 1, page_size: 100, total: 0 }
      : { items: [actor], page: 1, page_size: 100, total: 1 });
    render(app("/configuracion/seguridad"));
    await screen.findByRole("button", { name: /canceló un producto/ });
    openFilter("Miembro");
    await screen.findByRole("option", { name: actor.actor_display_name });
    vi.mocked(api).mockRejectedValue(new ApiError("Sin permiso", 403));
    const onEvent = vi.mocked(useBranchRealtime).mock.calls.at(-1)![1];
    act(() => onEvent());
    await screen.findAllByText("Sin permiso");
    expect(screen.queryByRole("button", { name: /canceló un producto/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("option", { name: actor.actor_display_name })).not.toBeInTheDocument();
  });

  it("links a discrepant cut to its exact historic register and cut", async () => {
    vi.mocked(api).mockImplementation(async (path) => path.includes("/audit/44") ? { ...detail, target: { kind: "cash_cut", branch_id: 1, register_id: 6, cut_id: 3741, label: "Corte #3741" } } : list);
    render(app());
    fireEvent.click(await screen.findByRole("button", { name: /canceló un producto/ }));
    expect(await screen.findByRole("link", { name: "Corte #3741" })).toHaveAttribute("href", "/caja?register_id=6&cut_id=3741");
  });

  it("links a withdrawal to the exact historic movement and register", async () => {
    vi.mocked(api).mockImplementation(async (path) => path.includes("/audit/44") ? { ...detail, target: { kind: "cash_movement", branch_id: 1, register_id: 6, movement_id: 9424, label: "Movimiento #9424" } } : list);
    render(app());
    fireEvent.click(await screen.findByRole("button", { name: /canceló un producto/ }));
    expect(await screen.findByRole("link", { name: "Movimiento #9424" })).toHaveAttribute("href", "/caja?tab=movements&register_id=6&movement_id=9424");
  });

  it("rejects invalid IDs and unsafe return destinations", () => {
    for (const value of ["1e3", "-3", "0", "999999999999999999999", "3.2", ""]) expect(positiveRouteId(value)).toBeNull();
    expect(positiveRouteId("42")).toBe(42);
    expect(auditReturnPath({ auditReturnTo: "https://untrusted.invalid" })).toBeNull();
    expect(auditReturnPath({ auditReturnTo: "/configuracion/seguridad-mal" })).toBeNull();
    expect(auditReturnPath({ auditReturnTo: "/configuracion/seguridad?page=2" })).toBe("/configuracion/seguridad?page=2");
  });
});
