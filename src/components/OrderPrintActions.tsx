import { Check, ChevronDown, Printer } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import "./order-print-actions.css";

type Props = {
  orderId: number; businessId: number; disabled?: boolean;
  canPrepareBoleta: boolean; canPrepareFactura: boolean; fiscalHint?: string;
  onPrint: () => void;
  onFiscalPrepare: (type: "01" | "03") => void;
};
type FiscalType = "boleta" | "factura";

export function OrderPrintActions(props: Props) {
  return <PrintActionsSession key={`${props.businessId}:${props.orderId}`} {...props} />;
}

function PrintActionsSession({ disabled, canPrepareBoleta, canPrepareFactura, fiscalHint, onPrint, onFiscalPrepare }: Props) {
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState({ left: 0, top: 0 });
  const wrapper = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const id = useId();
  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      if (!trigger.current || !menu.current) return;
      const anchor = trigger.current.getBoundingClientRect();
      const popup = menu.current.getBoundingClientRect();
      setPosition({
        left: Math.max(12, Math.min(anchor.right - popup.width, window.innerWidth - popup.width - 12)),
        top: anchor.bottom + popup.height + 12 <= window.innerHeight ? anchor.bottom + 6 : Math.max(12, anchor.top - popup.height - 6),
      });
    };
    place();
    const closeOnResize = () => {
      const restoreFocus = menu.current?.contains(document.activeElement);
      setOpen(false);
      if (restoreFocus) trigger.current?.focus();
    };
    window.addEventListener("resize", closeOnResize);
    window.addEventListener("scroll", place, true);
    return () => { window.removeEventListener("resize", closeOnResize); window.removeEventListener("scroll", place, true); };
  }, [open, canPrepareBoleta, canPrepareFactura, fiscalHint]);

  useEffect(() => {
    if (!open) return;
    menu.current?.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus();
    const outside = (event: PointerEvent) => { if (!wrapper.current?.contains(event.target as Node)) setOpen(false); };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault(); event.stopPropagation(); setOpen(false); trigger.current?.focus();
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape, true);
    return () => { document.removeEventListener("pointerdown", outside); document.removeEventListener("keydown", escape, true); };
  }, [open]);

  function choose(type: "note" | FiscalType) {
    setOpen(false);
    trigger.current?.focus();
    if (type === "note") { onPrint(); return; }
    onFiscalPrepare(type === "factura" ? "01" : "03");
  }

  return (
    <div className="order-print-actions" ref={wrapper}>
      <button type="button" className="button button-secondary order-print-note" disabled={disabled} onClick={onPrint}><Printer aria-hidden="true" />Imprimir nota de venta</button>
      <button type="button" className="button button-secondary order-print-arrow" ref={trigger} disabled={disabled} aria-label="Opciones de impresión" aria-haspopup="menu" aria-expanded={open} aria-controls={open ? `${id}-menu` : undefined} onClick={() => setOpen(!open)} onKeyDown={event => { if (event.key === "ArrowDown") { event.preventDefault(); setOpen(true); } }}><ChevronDown aria-hidden="true" /></button>
      {open && <div className="order-actions-menu order-print-menu" id={`${id}-menu`} role="menu" aria-label="Comprobante" ref={menu} style={{ position: "fixed", right: "auto", ...position }} onKeyDown={event => {
        if (event.key === "Tab") { setOpen(false); return; }
        const items = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'));
        const current = items.indexOf(document.activeElement as HTMLButtonElement);
        const index = event.key === "ArrowDown" ? (current + 1) % items.length : event.key === "ArrowUp" ? (current - 1 + items.length) % items.length : event.key === "Home" ? 0 : event.key === "End" ? items.length - 1 : null;
        if (index !== null) { event.preventDefault(); items[index]?.focus(); }
      }}>
        <span className="order-menu-label">Comprobante</span>
        <button type="button" role="menuitem" disabled={disabled} onClick={() => choose("note")}><Check aria-hidden="true" /><span>Nota de venta</span></button>
        {canPrepareBoleta && <button type="button" role="menuitem" disabled={disabled} onClick={() => choose("boleta")}><span className="order-print-menu-spacer" aria-hidden="true" /><span>Boleta</span></button>}
        {canPrepareFactura && <button type="button" role="menuitem" disabled={disabled} onClick={() => choose("factura")}><span className="order-print-menu-spacer" aria-hidden="true" /><span>Factura</span></button>}
        {fiscalHint && <span className="order-menu-label" role="status">{fiscalHint}</span>}
      </div>}
    </div>
  );
}
