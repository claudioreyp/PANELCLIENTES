import { useEffect, useRef, useState } from "react";
import { SettingsCard, SettingsFeedback } from "../components/settings/SettingsPrimitives";
import type { CertificateResult } from "./inspectCertificate";

const dateFormat = new Intl.DateTimeFormat("es-PE", { dateStyle: "long", timeZone: "UTC" });

export function PilotCertificateCheck({ ruc }: { ruc: string }) {
  return <CertificateFields key={ruc} ruc={ruc} />;
}

function CertificateFields({ ruc }: { ruc: string }) {
  const fileInput = useRef<HTMLInputElement>(null);
  const passwordInput = useRef<HTMLInputElement>(null);
  const active = useRef<Worker | null>(null);
  const timeout = useRef<number | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [ready, setReady] = useState(false);
  const [result, setResult] = useState<CertificateResult | null>(null);

  useEffect(() => () => {
    active.current?.terminate();
    window.clearTimeout(timeout.current);
  }, []);

  function changed() {
    setResult(null);
    setReady(Boolean(fileInput.current?.files?.length && passwordInput.current?.value && /^\d{11}$/.test(ruc)));
  }

  function finish(value: CertificateResult) {
    active.current?.terminate();
    active.current = null;
    window.clearTimeout(timeout.current);
    setBusy(false);
    setReady(false);
    setResult(value);
    if (value.status !== "error" && fileInput.current) fileInput.current.value = "";
  }

  function check() {
    const file = fileInput.current?.files?.[0];
    const input = passwordInput.current;
    if (!file || !input?.value || !ready || active.current) return;
    if (!/\.(p12|pfx)$/i.test(file.name) || !file.size || file.size > 1024 * 1024) {
      input.value = "";
      finish({ status: "error", message: "Elige un archivo .p12 o .pfx de hasta 1 MB." });
      return;
    }
    setBusy(true);
    setResult(null);
    try {
      const worker = new Worker(new URL("./certificate.worker.ts", import.meta.url), { type: "module" });
      active.current = worker;
      worker.onmessage = (event: MessageEvent<CertificateResult>) => finish(event.data);
      worker.onerror = event => {
        event.preventDefault();
        finish({ status: "error", message: "El navegador no pudo completar la comprobación. Vuelve a intentarlo." });
      };
      timeout.current = window.setTimeout(() => finish({ status: "error", message: "La comprobación tardó demasiado. Revisa el archivo antes de volver a intentarlo." }), 30000);
      worker.postMessage({ file, password: input.value, ruc });
    } catch {
      finish({ status: "error", message: "Este navegador no pudo iniciar la comprobación del certificado." });
    } finally {
      input.value = "";
    }
  }

  const expires = result && result.status !== "error" ? dateFormat.format(new Date(result.expires)) : null;
  return <SettingsCard title="Comprobar certificado en este equipo" description="El archivo y su contraseña se procesan solo en este navegador.">
    <div className="local-fiscal-form">
      <div className="local-fiscal-fields" style={{ alignItems: "start" }}>
        <label>Archivo del certificado<input type="file" accept=".p12,.pfx" ref={fileInput} onChange={changed} disabled={busy} /><small>.p12 o .pfx · hasta 1 MB</small></label>
        <label>Contraseña del certificado<input type="password" ref={passwordInput} autoComplete="off" maxLength={1024} onChange={changed} disabled={busy} /></label>
      </div>
      <div><button type="button" className="button button-secondary" onClick={check} disabled={!ready || busy}>{busy ? "Comprobando…" : "Comprobar certificado"}</button></div>
      <SettingsFeedback
        error={result?.status === "error" ? result.message : null}
        notice={result?.status === "unknown" ? `Archivo vigente hasta el ${expires}. El certificado no identifica el RUC en los campos reconocidos.` : null}
        success={result?.status === "confirmed" ? `El RUC coincide con ${ruc}. Certificado vigente hasta el ${expires}.` : null}
      />
    </div>
  </SettingsCard>;
}
