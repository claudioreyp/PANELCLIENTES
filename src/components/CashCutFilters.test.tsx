import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CashCutFilters, emptyCutFilters, type CutFilters } from "./CashCutFilters";

afterEach(cleanup);
const registers = [{ id: 8, name: "Principal" }, { id: 11, name: "Terraza" }];
const creators = [{ value: "member-a", label: "Turno de mañana" }, { value: "member-b", label: "Turno de noche" }];

function setup(initial = emptyCutFilters) {
  const applied = vi.fn();
  function Example() {
    const [filters, setFilters] = useState<CutFilters>(initial);
    return <><CashCutFilters filters={filters} onChange={next => { setFilters(next); applied(next); }} creators={creators} registers={registers} />
      <button type="button">Fuera</button></>;
  }
  render(<Example />);
  return applied;
}

describe("cash cut filter chips", () => {
  it("applies a positive ID on submit, and restores focus after applying or clearing it", () => {
    const applied = setup({ ...emptyCutFilters, registerId: "8" });
    const trigger = screen.getByRole("button", { name: "Id" });
    fireEvent.click(trigger);
    const dialog = screen.getByRole("dialog", { name: "Filtrar por Id" });
    const input = within(dialog).getByLabelText("Id del corte");
    expect(input).toHaveFocus();
    fireEvent.change(input, { target: { value: "0" } });
    expect(within(dialog).getByRole("button", { name: "Aplicar" })).toBeDisabled();
    fireEvent.change(input, { target: { value: "8449" } });
    expect(applied).not.toHaveBeenCalled();
    fireEvent.submit(dialog);
    expect(applied).toHaveBeenLastCalledWith({ ...emptyCutFilters, cutId: "8449", registerId: "8" });
    expect(trigger).toHaveFocus();
    expect(trigger).toHaveTextContent("#8449");
    fireEvent.click(screen.getByRole("button", { name: "Quitar filtro Id" }));
    expect(applied).toHaveBeenLastCalledWith({ ...emptyCutFilters, registerId: "8" });
    expect(trigger).toHaveFocus();
  });

  it("discards a draft on Escape or outside pointer, and applies the stable creator ID", () => {
    const applied = setup({ ...emptyCutFilters, createdBy: "member-a" });
    const trigger = screen.getByRole("button", { name: /Creado por.*Turno de mañana/ });
    fireEvent.click(trigger);
    const select = screen.getByRole("combobox", { name: "Creado por" });
    expect(select).toHaveClass("pos-register-select");
    fireEvent.change(select, { target: { value: "member-b" } });
    fireEvent.keyDown(select, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(trigger).toHaveFocus();
    fireEvent.click(trigger);
    expect(screen.getByRole("combobox")).toHaveValue("member-a");
    fireEvent.pointerDown(screen.getByRole("button", { name: "Fuera" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(applied).not.toHaveBeenCalled();
    fireEvent.click(trigger);
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "member-b" } });
    fireEvent.click(screen.getByRole("button", { name: "Aplicar" }));
    expect(applied).toHaveBeenLastCalledWith({ ...emptyCutFilters, createdBy: "member-b" });
    expect(trigger).toHaveTextContent("Turno de noche");
  });

  it("retains chips when applying and clearing date and result filters", () => {
    const applied = setup({ ...emptyCutFilters, cutId: "12" });
    expect(screen.queryByLabelText("Desde")).toBeNull();
    const more = screen.getByRole("button", { name: "Más filtros" });
    fireEvent.click(more);
    fireEvent.change(screen.getByLabelText("Desde"), { target: { value: "2026-11-02" } });
    fireEvent.change(screen.getByLabelText("Hasta"), { target: { value: "2026-11-01" } });
    expect(screen.getByRole("button", { name: "Aplicar" })).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Hasta"), { target: { value: "2026-11-28" } });
    fireEvent.change(screen.getByLabelText("Resultado"), { target: { value: "shortage" } });
    fireEvent.click(screen.getByRole("button", { name: "Aplicar" }));
    expect(applied).toHaveBeenLastCalledWith({ ...emptyCutFilters, cutId: "12", dateFrom: "2026-11-02", dateTo: "2026-11-28", result: "shortage" });
    expect(more).toHaveFocus();
    fireEvent.click(more);
    fireEvent.click(screen.getByRole("button", { name: "Limpiar fechas y resultado" }));
    expect(applied).toHaveBeenLastCalledWith({ ...emptyCutFilters, cutId: "12" });
  });
});
