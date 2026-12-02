import { useCallback, useEffect } from "react";
import { fiscalApi, fiscalTerminal, hasVerifiedPendingTicket, type FiscalDocument } from "./api";

export function hasPosTicket(doc: FiscalDocument) {
  return hasVerifiedPendingTicket(doc) || (doc.local_status === "accepted" && doc.provider_status === "ACEPTADO"
    && doc.pos_thermal_available === true && ["01", "03"].includes(doc.document_type));
}

export function canPrintDocument(doc: FiscalDocument) {
  return hasPosTicket(doc) || (doc.local_status === "accepted"
    && doc.artifacts.some(file => file.kind === "pdf" && file.media_type === "application/pdf"));
}

export function canPrintWidth(doc: FiscalDocument, width: 58 | 80) {
  return hasPosTicket(doc) || (doc.local_status === "accepted"
    && doc.artifacts.some(file => file.kind === "pdf" && file.format === `ticket${width}mm` && file.media_type === "application/pdf"));
}

export function allFilesReady(doc: FiscalDocument) {
  return ["A4", "A5", "ticket58mm", "ticket80mm"].every(format => doc.artifacts.some(file => file.kind === "pdf" && file.format === format))
    && ["xml", "cdr"].every(kind => doc.artifacts.some(file => file.kind === kind));
}

export function needsPrintUpdate(doc: FiscalDocument) {
  if (doc.local_status === "accepted") return !canPrintDocument(doc);
  return !fiscalTerminal(doc.local_status);
}

export function awaitsFiscalReview(doc: FiscalDocument) {
  return ["unknown", "manual_review", "reconciliation_required"].includes(doc.local_status);
}

function pendingCheckDelay(elapsed: number) {
  if (elapsed < 30_000) return 600;
  if (elapsed < 60_000) return 1500;
  if (elapsed < 120_000) return 4000;
  return 12_000;
}

export function useFiscalDocumentUpdates(
  doc: FiscalDocument | null, onUpdate: (value: FiscalDocument) => void, followOtherFiles = false, width?: 58 | 80,
) {
  const id = doc?.id, orderId = doc?.order_id, environment = doc?.environment;
  // Until acceptance, the same evidence unlocks both thermal widths. Keep the pending read in flight as printer settings load.
  const requestedWidth = doc?.local_status === "accepted" ? width : undefined;
  const printable = useCallback((value: FiscalDocument) => requestedWidth ? canPrintWidth(value, requestedWidth) : canPrintDocument(value), [requestedWidth]);
  const fast = !!doc && (needsPrintUpdate(doc) || (doc.local_status === "accepted" && !printable(doc)));
  const slow = !fast && !!doc && doc.local_status === "accepted" && followOtherFiles && canPrintDocument(doc) && !allFilesReady(doc);
  const awaitingReview = !!doc && awaitsFiscalReview(doc);
  const canWait = doc?.print_wait_supported === true && fast && !awaitingReview && !canPrintDocument(doc);
  useEffect(() => {
    if (!id || (!fast && !slow)) return;
    const path = `/documents/${encodeURIComponent(id)}`;
    const started = Date.now();
    let timer: number;
    let waitEnabled = canWait;
    const controller = new AbortController();
    function schedule() {
      const elapsed = Date.now() - started;
      if (controller.signal.aborted || (slow && elapsed >= 120_000)) return;
      const waitForPrint = waitEnabled && elapsed < 30_000;
      const delay = waitForPrint ? 0 : awaitingReview ? 12_000 : slow ? 5000 : pendingCheckDelay(elapsed);
      timer = window.setTimeout(async () => {
        const requestedAt = performance.now();
        try {
          const next = await fiscalApi<FiscalDocument>(waitForPrint ? `${path}/wait-for-print` : path, { signal: controller.signal });
          if (controller.signal.aborted) return;
          if (next.id !== id || next.order_id !== orderId || next.environment !== environment) return;
          onUpdate(next);
          if (!needsPrintUpdate(next) && (next.local_status !== "accepted" || printable(next)) && !(followOtherFiles && canPrintDocument(next) && !allFilesReady(next))) return;
          // An immediate pending response must not create a tight request loop.
          if (waitForPrint && (performance.now() - requestedAt < 500 || awaitsFiscalReview(next) || canPrintDocument(next))) waitEnabled = false;
        } catch {
          // Agents on an older API and intermittent transport failures use the ordinary GET.
          waitEnabled = false;
        }
        schedule();
      }, delay);
    }
    schedule();
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [id, orderId, environment, fast, slow, awaitingReview, canWait, followOtherFiles, onUpdate, printable]);
}
