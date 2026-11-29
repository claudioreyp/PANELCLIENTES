import { ChevronDown, CirclePlus, Filter, SlidersHorizontal, X } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { FilterPopover } from "../FilterPopover";

export const auditCategories = [
  ["order_cancellation", "Pedidos cancelados"],
  ["item_cancellation", "Platos cancelados"],
  ["amount_reduction", "Reducciones de importe"],
  ["cash_withdrawal", "Retiros de efectivo"],
  ["cash_discrepancy", "Cortes con diferencias"],
  ["refund_method_change", "Reembolsos con otro método"],
] as const;

export type AuditFilters = { from: string; to: string; category: string; action: string; member: string };
type Props = {
  filters: AuditFilters;
  onChange: (next: AuditFilters) => void;
  members: { value: string; label: string }[];
  onMembersOpenChange: (open: boolean) => void;
  membersLoading: boolean;
  membersError: string | null;
  onRetryMembers: () => void;
};
const labels = { category: "Acción", member: "Miembro", dates: "Más filtros" };
type Field = keyof typeof labels;
type Editor = { field: Field; anchor: HTMLButtonElement };
const fields = ["category", "member", "dates"] as const;
const actionOptions = auditCategories.map(([value, label]) => ({ value, label }));

export function SecurityAuditFilters(props: Props) {
  const { filters, members, onChange, onMembersOpenChange } = props;
  const [expanded, setExpanded] = useState(false);
  const [editor, setEditor] = useState<Editor | null>(null);
  const triggers = useRef<Partial<Record<Field, HTMLButtonElement | null>>>({});
  const barId = useId();
  const dialogId = useId();
  const dateCount = Number(Boolean(filters.from)) + Number(Boolean(filters.to));
  const actionLabel = actionOptions.find(option => option.value === filters.category)?.label;
  const values = {
    category: actionLabel || (filters.action && "Acción seleccionada"),
    member: filters.member && (members.find(option => option.value === filters.member)?.label || "Miembro seleccionado"),
  };
  const filterCount = Number(Boolean(values.category)) + Number(Boolean(values.member)) + Number(dateCount > 0);
  const membersOpen = editor?.field === "member";
  useEffect(() => {
    if (!membersOpen) return;
    onMembersOpenChange(true);
    return () => onMembersOpenChange(false);
  }, [membersOpen, onMembersOpenChange]);

  function close(restoreFocus = true) {
    if (restoreFocus) editor?.anchor.focus();
    setEditor(null);
  }

  return <>
    <div className="security-audit-filter-toolbar">
      <button type="button" className="button button-secondary" aria-expanded={expanded} aria-controls={barId}
        onClick={() => { setEditor(null); setExpanded(!expanded); }}>
        {expanded ? <X aria-hidden="true" /> : <Filter aria-hidden="true" />}
        Filtros{!expanded && filterCount > 0 && ` (${filterCount})`}
      </button>
    </div>
    {expanded && <div className="cash-cut-filters" id={barId} role="group" aria-label="Filtros del historial de seguridad">
      {fields.map(field => {
        const isDates = field === "dates";
        const value = isDates ? "" : values[field];
        const isOpen = editor?.field === field;
        return <div className={`cash-cut-filter-slot${isDates ? " cash-cut-filter-more" : ""}`} key={field}>
          <div className={isDates ? undefined : `cash-cut-chip${value ? " is-applied" : ""}`}>
            <button type="button" ref={node => { triggers.current[field] = node; }}
              className={isDates ? "cash-cut-more-trigger" : "cash-cut-chip-trigger"} aria-haspopup="dialog"
              aria-expanded={isOpen} aria-controls={isOpen ? dialogId : undefined}
              onClick={event => {
                if (isOpen) { close(); return; }
                setEditor({ field, anchor: event.currentTarget });
              }}>
              {isDates ? <SlidersHorizontal aria-hidden="true" /> : !value && <CirclePlus aria-hidden="true" />}
              {labels[field]}{isDates && dateCount > 0 && ` (${dateCount})`}
              {value && <><strong title={value}>{value}</strong><ChevronDown aria-hidden="true" /></>}
            </button>
            {value && <button type="button" className="cash-cut-chip-remove" aria-label={`Quitar filtro ${labels[field]}`}
              onClick={() => {
                onChange(field === "category" ? { ...filters, category: "", action: "" } : { ...filters, member: "" });
                setEditor(null);
                triggers.current[field]?.focus();
              }}><X aria-hidden="true" /></button>}
          </div>
          {isOpen && <AuditFilterEditor key={field} {...props} editor={editor} id={dialogId} onClose={close} />}
        </div>;
      })}
      {filterCount > 0 && <button type="button" className="cash-cut-more-trigger" onClick={() => {
        onChange({ category: "", action: "", member: "", from: "", to: "" });
        setEditor(null);
        triggers.current.category?.focus();
      }}>Quitar filtros</button>}
    </div>}
  </>;
}

function AuditFilterEditor({ filters, onChange, members, membersLoading, membersError, onRetryMembers, editor, id, onClose }: Props & {
  editor: Editor; id: string; onClose: (restoreFocus?: boolean) => void;
}) {
  const { field, anchor } = editor;
  const [draft, setDraft] = useState(filters);
  const isDates = field === "dates";
  const options = field === "member" ? members : actionOptions;
  const loading = field === "member" && membersLoading;
  const error = field === "member" && membersError;
  const badRange = draft.from && draft.to && draft.from > draft.to;
  const valid = isDates ? !badRange : !loading && !error && options.some(option => option.value === draft[field]);

  function apply() {
    if (!valid) return;
    if (isDates) onChange({ ...filters, from: draft.from, to: draft.to });
    else if (field === "category") onChange({ ...filters, category: draft.category, action: "" });
    else onChange({ ...filters, member: draft.member });
    onClose();
  }

  return <FilterPopover id={id} anchor={anchor} onClose={onClose} onApply={apply}
    label={isDates ? labels.dates : `Filtrar por ${labels[field]}`}
    title={isDates ? <strong>{labels.dates}</strong> : <>Filtrar por: <strong>{labels[field]}</strong></>}>
    {isDates ? <>
      <label>Desde<input type="date" value={draft.from} max={draft.to || undefined}
        onChange={event => setDraft({ ...draft, from: event.target.value })} /></label>
      <label>Hasta<input type="date" value={draft.to} min={draft.from || undefined}
        onChange={event => setDraft({ ...draft, to: event.target.value })} /></label>
      {badRange && <span role="alert" className="cash-cut-filter-error">La fecha inicial no puede ser posterior a la final.</span>}
      {(filters.from || filters.to) && <button type="button" className="button button-secondary"
        onClick={() => { onChange({ ...filters, from: "", to: "" }); onClose(); }}>Limpiar fechas</button>}
    </> : <>
      <select className="pos-register-select" aria-label={labels[field]} value={draft[field]} disabled={loading || Boolean(error) || !options.length}
        onChange={event => setDraft({ ...draft, [field]: event.target.value })}>
        <option value="" disabled>{field === "category" ? "Selecciona una acción" : loading ? "Cargando miembros…" : !options.length ? "Sin miembros disponibles" : "Selecciona un miembro"}</option>
        {options.map(option => <option value={option.value} key={option.value}>{option.label}</option>)}
      </select>
      {error && <div role="alert" className="cash-cut-filter-error">{error}
        <button type="button" className="button button-secondary" onClick={onRetryMembers}>Reintentar</button>
      </div>}
    </>}
    <button type="submit" className="button button-primary" disabled={!valid}>Aplicar</button>
  </FilterPopover>;
}
