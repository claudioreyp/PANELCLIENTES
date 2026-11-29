import { useEffect, useLayoutEffect, useRef, type ReactNode } from "react";
import "./CashCutFilters.css";

type Props = {
  id: string;
  anchor: HTMLButtonElement;
  label: string;
  title: ReactNode;
  onClose: (restoreFocus?: boolean) => void;
  onApply: () => void;
  children: ReactNode;
};

export function FilterPopover({ id, anchor, label, title, onClose, onApply, children }: Props) {
  const surface = useRef<HTMLFormElement>(null);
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

  return <form ref={surface} id={id} className="cash-cut-popover" role="dialog" tabIndex={-1}
    aria-label={label}
    onKeyDown={event => {
      if (event.key !== "Escape") return;
      if (window.CSS?.supports?.("selector(:open)") && event.currentTarget.querySelector("select:open")) return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
    }}
    onSubmit={event => { event.preventDefault(); onApply(); }}>
    <header>{title}</header>
    <div className="cash-cut-popover-fields">{children}</div>
  </form>;
}
