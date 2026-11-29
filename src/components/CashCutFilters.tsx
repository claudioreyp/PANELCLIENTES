import { ChevronDown, CirclePlus, SlidersHorizontal, X } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import "./CashCutFilters.css";

export type CutFilters = {
  cutId: string;
  createdBy: string;
  registerId: string;
  dateFrom: string;
  dateTo: string;
  result: string;
};

export const emptyCutFilters: CutFilters = { cutId: "", createdBy: "", registerId: "", dateFrom: "", dateTo: "", result: "" };
const labels = { cutId: "Id", createdBy: "Creado por", registerId: "Caja", more: "Más filtros" };
type FilterKey = keyof typeof labels;
const primaryKeys = ["cutId", "createdBy", "registerId"] as const;
type Props = {
  filters: CutFilters;
  onChange: (next: CutFilters) => void;
  registers: { id: number; name: string }[];
  creators: { value: string; label: string }[];
  creatorsLoading?: boolean;
  creatorsError?: string | null;
  onRetryCreators?: () => void;
};

export function CashCutFilters(props: Props) {
  const { filters, registers, creators, onChange } = props;
  const [open, setOpen] = useState<FilterKey | null>(null);
  const triggers = useRef<Partial<Record<FilterKey, HTMLButtonElement | null>>>({});
  const panelId = useId();
  const extraCount = [filters.dateFrom, filters.dateTo, filters.result].filter(Boolean).length;
  const values = {
    cutId: filters.cutId && `#${filters.cutId}`,
    createdBy: filters.createdBy && (creators.find(person => person.value === filters.createdBy)?.label || "Seleccionado"),
    registerId: filters.registerId && (registers.find(register => String(register.id) === filters.registerId)?.name || `#${filters.registerId}`),
  };

  function close(key: FilterKey, restoreFocus = true) {
    setOpen(null);
    if (restoreFocus) triggers.current[key]?.focus();
  }

  function editor(key: FilterKey) {
    const trigger = triggers.current[key];
    return open === key && trigger && <FilterEditor key={key} {...props} field={key} id={panelId} anchor={trigger} onClose={restoreFocus => close(key, restoreFocus)} />;
  }

  function triggerProps(key: FilterKey) {
    return {
      ref: (node: HTMLButtonElement | null) => { triggers.current[key] = node; },
      type: "button" as const,
      "aria-haspopup": "dialog" as const,
      "aria-expanded": open === key,
      "aria-controls": open === key ? panelId : undefined,
      onClick: () => setOpen(current => current === key ? null : key),
    };
  }

  return <div className="cash-cut-filters" role="group" aria-label="Filtros de cortes">
    {primaryKeys.map(key => <div className="cash-cut-filter-slot" key={key}>
      <div className={`cash-cut-chip${values[key] ? " is-applied" : ""}`}>
        <button {...triggerProps(key)} className="cash-cut-chip-trigger">
          {!values[key] && <CirclePlus aria-hidden="true" />}
          {labels[key]}
          {values[key] && <><strong title={values[key]}>{values[key]}</strong><ChevronDown aria-hidden="true" /></>}
        </button>
        {values[key] && <button type="button" className="cash-cut-chip-remove" aria-label={`Quitar filtro ${labels[key]}`}
          onClick={() => { onChange({ ...filters, [key]: "" }); close(key); }}><X aria-hidden="true" /></button>}
      </div>
      {editor(key)}
    </div>)}
    <div className="cash-cut-filter-slot cash-cut-filter-more">
      <button {...triggerProps("more")} className="cash-cut-more-trigger">
        <SlidersHorizontal aria-hidden="true" /> Más filtros{extraCount > 0 && ` (${extraCount})`}
      </button>
      {editor("more")}
    </div>
  </div>;
}

function FilterEditor({ field, id, anchor, filters, onChange, onClose, registers, creators, creatorsLoading, creatorsError, onRetryCreators }: Props & {
  field: FilterKey; id: string; anchor: HTMLButtonElement; onClose: (restoreFocus?: boolean) => void;
}) {
  const [draft, setDraft] = useState(filters);
  const surface = useRef<HTMLFormElement>(null);
  const options = field === "createdBy" ? creators : registers.map(register => ({ value: String(register.id), label: register.name }));
  const isSelect = field === "createdBy" || field === "registerId";
  const creatorUnavailable = field === "createdBy" && (creatorsLoading || Boolean(creatorsError));
  const valid = field === "cutId" ? /^[0-9]+$/.test(draft.cutId) && Number.isSafeInteger(Number(draft.cutId)) && Number(draft.cutId) > 0
    : isSelect ? !creatorUnavailable && options.some(item => item.value === draft[field])
    : !draft.dateFrom || !draft.dateTo || draft.dateFrom <= draft.dateTo;

  useLayoutEffect(() => {
    const panel = surface.current!;
    const viewport = window.visualViewport;
    function position() {
      const rect = anchor.getBoundingClientRect();
      const left = (viewport?.offsetLeft ?? 0) + 8;
      const top = (viewport?.offsetTop ?? 0) + 8;
      const right = left + (viewport?.width ?? window.innerWidth) - 16;
      const bottom = top + (viewport?.height ?? window.innerHeight) - 16;
      panel.style.maxWidth = `${right - left}px`;
      const below = bottom - rect.bottom - 4;
      const above = rect.top - top - 4;
      const flip = panel.scrollHeight > below && above > below;
      panel.style.maxHeight = `${Math.max(48, flip ? above : below)}px`;
      panel.style.left = `${Math.max(left, Math.min(rect.left, right - panel.offsetWidth))}px`;
      const desiredTop = flip ? rect.top - panel.offsetHeight - 4 : rect.bottom + 4;
      panel.style.top = `${Math.max(top, Math.min(desiredTop, bottom - panel.offsetHeight))}px`;
    }
    position();
    (panel.querySelector<HTMLElement>("input, select:enabled, button:enabled") || panel).focus({ preventScroll: true });
    window.addEventListener("resize", position);
    window.addEventListener("scroll", position, true);
    viewport?.addEventListener("resize", position);
    viewport?.addEventListener("scroll", position);
    const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(position) : null;
    observer?.observe(panel);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", position);
      window.removeEventListener("scroll", position, true);
      viewport?.removeEventListener("resize", position);
      viewport?.removeEventListener("scroll", position);
    };
  }, [anchor]);

  useEffect(() => {
    function outside(event: Event) {
      if (event.target instanceof Node && !surface.current?.contains(event.target) && !anchor.contains(event.target)) onClose(false);
    }
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
    };
  }, [anchor, onClose]);

  function commit() {
    if (!valid) return;
    const change = field === "more" ? { dateFrom: draft.dateFrom, dateTo: draft.dateTo, result: draft.result }
      : { [field]: field === "cutId" ? String(Number(draft.cutId)) : draft[field] };
    onChange({ ...filters, ...change });
    onClose();
  }

  return <form ref={surface} id={id} className="cash-cut-popover" role="dialog" tabIndex={-1}
    aria-label={field === "more" ? labels.more : `Filtrar por ${labels[field]}`}
    onKeyDown={event => {
      if (event.key !== "Escape") return;
      if (window.CSS?.supports?.("selector(:open)") && event.currentTarget.querySelector("select:open")) return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
    }}
    onSubmit={event => { event.preventDefault(); commit(); }}>
    <header>{field === "more" ? <strong>{labels.more}</strong> : <>Filtrar por: <strong>{labels[field]}</strong></>}</header>
    <div className="cash-cut-popover-fields">
      {field === "cutId" && <input type="number" min="1" step="1" inputMode="numeric" aria-label="Id del corte"
        value={draft.cutId} onChange={event => setDraft({ ...draft, cutId: event.target.value })} />}
      {isSelect && <select className="pos-register-select" aria-label={labels[field]} value={draft[field]} disabled={creatorUnavailable || !options.length}
        onChange={event => setDraft({ ...draft, [field]: event.target.value })}>
        <option value="" disabled>{creatorUnavailable ? (creatorsLoading ? "Cargando responsables…" : "Sin datos") : !options.length
          ? (field === "createdBy" ? "Sin responsables" : "Sin cajas") : (field === "createdBy" ? "Selecciona una persona" : "Selecciona una caja")}</option>
        {options.map(item => <option key={item.value} value={item.value}>{item.label}</option>)}
      </select>}
      {field === "createdBy" && creatorsError && <div role="alert" className="cash-cut-filter-error">
        {creatorsError}{onRetryCreators && <button type="button" className="button button-secondary" onClick={onRetryCreators}>Reintentar</button>}
      </div>}
      {field === "more" && <>
        <label>Desde<input type="date" value={draft.dateFrom} max={draft.dateTo || undefined} onChange={event => setDraft({ ...draft, dateFrom: event.target.value })} /></label>
        <label>Hasta<input type="date" value={draft.dateTo} min={draft.dateFrom || undefined} onChange={event => setDraft({ ...draft, dateTo: event.target.value })} /></label>
        <label>Resultado<select className="pos-register-select" value={draft.result} onChange={event => setDraft({ ...draft, result: event.target.value })}>
          <option value="">Todos</option><option value="balanced">Sin diferencia</option><option value="discrepancy">Con cualquier diferencia</option>
          <option value="surplus">Con sobrante</option><option value="shortage">Con faltante</option><option value="mixed">Con diferencias por método</option>
        </select></label>
        {(filters.dateFrom || filters.dateTo || filters.result) && <button className="button button-secondary" type="button"
          onClick={() => { onChange({ ...filters, dateFrom: "", dateTo: "", result: "" }); onClose(); }}>Limpiar fechas y resultado</button>}
      </>}
      <button className="button button-primary" type="submit" disabled={!valid}>Aplicar</button>
    </div>
  </form>;
}
