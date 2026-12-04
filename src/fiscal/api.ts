import { api, apiBlob } from "../lib/api";

export type FiscalType = "01" | "03" | "07" | "08";
export const fiscalRegimeLabel = (value: string) => ({ NRUS: "Nuevo RUS", RER: "Régimen Especial de Renta", RMT: "Régimen MYPE Tributario", GENERAL: "Régimen General" }[value] || "Por confirmar");
export const fiscalTypeLabel = (value: string) => ({ "01": "Factura", "03": "Boleta", "07": "Nota de crédito", "08": "Nota de débito" }[value] || "Comprobante");
export const fiscalOriginalPdfLabel = (environment: string) => environment === "mock" ? "PDF original de práctica" : "PDF de APISUNAT";
export const fiscalPdfFormatLabel = (format: string) => ({ A4: "Hoja A4", A5: "Hoja A5", ticket58mm: "Ticket de 58 mm", ticket80mm: "Ticket de 80 mm" }[format] || format);
export type FiscalCustomer = { document_type?: "DNI" | "RUC" | null; document_number?: string; name?: string; email?: string };
export type FiscalSeries = { id?: number; document_type: string; series: string; last_number: number; enabled: boolean };
export type FiscalIssuer = {
  id?: number; business_id?: number; branch_id?: number; environment: "mock" | "development" | "production";
  ruc: string; legal_name: string; address: string; establishment_code?: string; ubigeo: string; currency: "PEN";
  tax_regime: "NRUS" | "RER" | "RMT" | "GENERAL"; verified_at?: string | null; verification_note: string;
  default_affectation: "10" | "20" | "30"; default_tax_rate: string; reduced_rate_verified: boolean;
  version: number; series: FiscalSeries[];
  tax_profiles?: Record<string, { affectation: string; tax_rate: string }>;
};
export type CredentialStatus = { configured: boolean; environment?: string; status?: string; message?: string };
export type BusinessFiscalConnection = { issuer_id: number; branch_name: string; ruc: string; legal_name: string; tax_regime: string; version: number };
export type FiscalSettings = { configured: boolean; issuer: FiscalIssuer | null; production_enabled: boolean; production_preview_enabled?: boolean; first_production_accepted_at?: string | null; credential_status?: CredentialStatus; business_connections?: BusinessFiscalConnection[]; business_regime_changed?: boolean };
export type FiscalRequest = { order_id: number; expected_version: number; document_type: FiscalType; customer: FiscalCustomer; buyer_identification_requested?: boolean; original_document_id?: string; reason?: string; reason_code?: string; adjustment_amount?: string };
export type FiscalSnapshot = {
  order_id: number; order_folio: number | string; order_version: number; document_type: string;
  customer: FiscalCustomer; issuer: FiscalIssuer;
  items: { order_item_id: number | null; description: string; quantity: string; unit_price: string; gross_amount: string; discount: string; net_amount: string; tax_amount: string; total: string; affectation: string | null; tax_rate: string | null }[];
  subtotal: string; discount: string; delivery_fee: string; taxable_base: string; tax_amount: string; total: string; currency: string; issued_at: string;
  original_document_id?: string; original_file_name?: string; reason?: string; reason_code?: string;
};
export type FiscalPreview = { preview_hash: string; snapshot: FiscalSnapshot; issues: { code?: string; message?: string }[]; emission_allowed: boolean; environment: string; allowed_document_types: string[] };
export type FiscalDocument = {
  id: string; order_id: number; document_type: string; series: string; number: string | number; file_name: string;
  environment: string; local_status: string; provider_status: string | null; version: number;
  pos_thermal_available?: boolean; pos_thermal_width_mm?: 58 | 80 | null; print_wait_supported?: boolean;
  total: string; currency: string; created_at: string; faults: unknown[]; notes: unknown[];
  artifacts: { id: string; kind: string; format: string; media_type: string; download_url: string }[]; snapshot: FiscalSnapshot;
};

export async function fiscalApi<T>(path: string, options: RequestInit & { idempotencyKey?: string } = {}) {
  return api<T>(`/fiscal${path}`, options);
}
export async function downloadFiscalPdf(document: FiscalDocument, artifactId: string) {
  return downloadFiscalArtifact(document, artifactId, "pdf");
}
async function readFiscalArtifact(document: FiscalDocument, artifactId: string, requiredKind?: string, signal?: AbortSignal) {
  const artifact = document.artifacts.find(item => item.id === artifactId && (!requiredKind || item.kind === requiredKind));
  if (!artifact) throw new Error("El archivo todavía no está disponible para este comprobante.");
  if (artifact.kind === "pdf" && document.local_status !== "accepted") throw new Error("El PDF estará disponible cuando el comprobante sea aceptado.");
  // Build the authenticated local route ourselves. Never navigate to a provider URL.
  const blob = await apiBlob(`/fiscal/documents/${encodeURIComponent(document.id)}/artifacts/${encodeURIComponent(artifact.id)}`, { signal, cache: "no-store" });
  return { artifact, blob };
}
export async function readFiscalPdf(document: FiscalDocument, artifactId: string, signal?: AbortSignal) {
  const { blob } = await readFiscalArtifact(document, artifactId, "pdf", signal);
  return validatePdf(blob);
}
async function validatePdf(blob: Blob) {
  if (blob.type !== "application/pdf" || await blob.slice(0, 5).text() !== "%PDF-") throw new Error("No se pudo abrir el PDF del comprobante.");
  return blob;
}
export type ThermalSampleInput = { document_type: "01" | "03"; width: 58 | 80; logo_data_url: string | null; footer: string; subtitle: string };
export async function readThermalSample(input: ThermalSampleInput, signal: AbortSignal) {
  return validatePdf(await apiBlob("/fiscal/thermal/preview", { method: "POST", body: JSON.stringify(input), cache: "no-store", signal }));
}
export function hasVerifiedPendingTicket(document: FiscalDocument) {
  return ["development", "production"].includes(document.environment) && ["01", "03"].includes(document.document_type)
    && document.local_status === "pending" && document.provider_status === "PENDIENTE" && document.pos_thermal_available === true;
}
export async function readFiscalThermal(document: FiscalDocument, width: 58 | 80, signal: AbortSignal) {
  const accepted = document.local_status === "accepted" && document.provider_status === "ACEPTADO"
    && document.pos_thermal_available === true && ["01", "03"].includes(document.document_type);
  if (!accepted && !hasVerifiedPendingTicket(document)) {
    throw new Error("Este comprobante solo dispone de la presentación original.");
  }
  return validatePdf(await apiBlob(`/fiscal/documents/${encodeURIComponent(document.id)}/thermal/${width}`, { cache: "no-store", signal }));
}
export function downloadFiscalBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const anchor = window.document.createElement("a");
  anchor.href = url; anchor.download = filename; anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
export async function downloadFiscalArtifact(document: FiscalDocument, artifactId: string, requiredKind?: string) {
  const { artifact, blob } = await readFiscalArtifact(document, artifactId, requiredKind);
  const extension = artifact.media_type === "application/pdf" ? "pdf" : artifact.media_type === "application/zip" ? "zip" : "xml";
  const environment = fiscalFileSuffix(document.environment);
  downloadFiscalBlob(blob, `${document.file_name || document.id}${environment}-${artifact.kind === "pdf" ? artifact.format : artifact.kind}.${extension}`);
}
export const environmentLabel = (value: string) => value === "mock" ? "Práctica" : value === "development" ? "Desarrollo APISUNAT" : value === "production" ? "Producción" : "Ambiente sin verificar";
export const fiscalStatusLabel = (value: string) => ({ draft: "Borrador", queued: "En proceso", sending: "En proceso", submitting: "En proceso", processing: "En proceso", pending: "Pendiente de respuesta", accepted: "Aceptado", rejected: "Rechazado", exception: "Excepción", unknown: "Resultado por confirmar", manual_review: "Requiere revisión", reconciliation_required: "Resultado por confirmar", failed: "No emitido" }[value] || "Resultado por confirmar");
export const fiscalTerminal = (value: string) => ["accepted", "rejected", "exception", "failed"].includes(value);

function providerText(value: unknown): string {
  const text = value && typeof value === "object" && "_text" in value ? value._text : value;
  return typeof text === "string" || typeof text === "number" ? String(text).trim() : "";
}

export function fiscalProviderMessage(value: unknown, fallback = "Revisa el estado del comprobante."): string {
  if (!value || typeof value !== "object") return providerText(value) || fallback;
  const detail = value as Record<string, unknown>;
  const code = providerText(detail.faultcode) || providerText(detail.code);
  const message = providerText(detail.faultstring) || providerText(detail.message) || providerText(detail._text);
  return [code, message].filter(Boolean).join(" · ") || fallback;
}

export const fiscalMoney = (value: string | number) => new Intl.NumberFormat("es-PE", { style: "currency", currency: "PEN" }).format(Number(value));

export const fiscalFileSuffix = (environment: string) => environment === "development" ? "-DESARROLLO" : environment === "mock" ? "-PRACTICA" : "";
