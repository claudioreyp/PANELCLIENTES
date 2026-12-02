import { useEffect, useState } from "react";
import { fiscalApi } from "./api";

type IdentityResult = {
  status: "found" | "not_found" | "ambiguous" | "unavailable";
  name: string | null;
  source: "sunat_padron" | "restaurant_history" | "apisunat";
  source_date: string | null;
};

export function useIdentityLookup(usage: "issuer" | "buyer", type: "RUC" | "DNI" | "none", number: string, enabled: boolean, orderId?: number) {
  const valid = type === "RUC" ? /^\d{11}$/.test(number) : type === "DNI" && /^\d{8}$/.test(number);
  const body = enabled && valid ? JSON.stringify({ usage, document_type: type, document_number: number, order_id: orderId }) : "";
  const [result, setResult] = useState<{ body: string; value: IdentityResult | null } | null>(null);
  useEffect(() => {
    if (!body) { setResult(null); return; }
    const controller = new AbortController();
    let timeout: number | undefined;
    const timer = window.setTimeout(async () => {
      timeout = window.setTimeout(() => { controller.abort(); setResult({ body, value: null }); }, 8000);
      try {
        const value = await fiscalApi<IdentityResult>("/identity-lookup", { method: "POST", body, signal: controller.signal, cache: "no-store" });
        if (!controller.signal.aborted) setResult({ body, value });
      } catch {
        if (!controller.signal.aborted) setResult({ body, value: null });
      } finally { window.clearTimeout(timeout); }
    }, 220);
    return () => { window.clearTimeout(timer); window.clearTimeout(timeout); controller.abort(); };
  }, [body]);
  if (!body) return { name: null, message: "", loading: false };
  if (result?.body !== body) return { name: null, message: type === "RUC" ? "Buscando la razón social…" : "Buscando el nombre del cliente…", loading: true };
  const value = result.value;
  const publication = value?.source_date?.split("T")[0].split("-");
  const padron = publication?.length === 3 ? `Padrón SUNAT del ${publication.reverse().join("/")}` : "Padrón de SUNAT";
  if (value?.status === "found" && value.name) {
    const sources = {
      sunat_padron: padron,
      restaurant_history: "Nombre registrado en los comprobantes de esta sucursal.",
      apisunat: type === "RUC" ? "Razón social consultada en APISUNAT." : "Nombre consultado en APISUNAT.",
    };
    return { name: value.name, message: sources[value.source], loading: false };
  }
  let message = type === "RUC" ? "Consulta no disponible. Puedes escribir la razón social." : "Consulta no disponible. Puedes escribir el nombre.";
  if (value?.source === "apisunat") {
    if (type === "RUC") {
      message = value.status === "not_found"
        ? "APISUNAT no encontró este RUC. Puedes escribir la razón social."
        : "No se pudo consultar APISUNAT. Puedes escribir la razón social.";
    } else {
      message = value.status === "not_found"
        ? "APISUNAT no devolvió un nombre para este DNI. Puedes escribirlo."
        : "No se pudo consultar APISUNAT. Puedes escribir el nombre.";
    }
  } else if (value?.status === "not_found") {
    message = type === "RUC" ? `${padron}. RUC sin coincidencia. Puedes escribir la razón social.` : "DNI sin nombre registrado en esta sucursal. Puedes escribirlo.";
  }
  if (value?.status === "ambiguous") message = "Hay distintos nombres registrados para este documento. Confirma el nombre con el cliente.";
  return { name: null, message, loading: false };
}
