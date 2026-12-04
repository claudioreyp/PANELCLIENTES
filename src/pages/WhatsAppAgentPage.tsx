import { useEffect } from "react";
import { useBlocker } from "react-router-dom";
import { AgentSettings } from "../components/settings/AgentSettings";
import { SettingsCard, SettingsConfirmDialog } from "../components/settings/SettingsPrimitives";
import { SettingsStateProvider, type DirtyRegistration } from "../components/settings/SettingsState";
import { WhatsAppConnection } from "../components/settings/WhatsAppConnection";
import { useAuth } from "../lib/auth";
import { useTenant } from "../lib/tenant";

export default function WhatsAppAgentPage({ registration, onRegistration }: {
  registration: DirtyRegistration; onRegistration: (value: DirtyRegistration) => void;
}) {
  const { user } = useAuth();
  const { context, branch } = useTenant();
  const blocked = registration.dirty || registration.saving;
  const blocker = useBlocker(blocked);
  useEffect(() => {
    if (!blocked) return;
    function beforeUnload(event: BeforeUnloadEvent) { event.preventDefault(); event.returnValue = ""; }
    window.addEventListener("beforeunload", beforeUnload);
    return () => window.removeEventListener("beforeunload", beforeUnload);
  }, [blocked]);

  if (!branch || !context || !user) return null;
  const scope = `${user.id}:${context.business.id}:${branch.id}`;
  return <section className="page-stack agent-workspace">
    <h1>Agente de WhatsApp</h1>
    <SettingsStateProvider key={scope} scopeKey={scope} onRegistration={onRegistration}>
      <AgentSettings />
      {localStorage.getItem("impulsa.authMode") === "supabase"
        ? <WhatsAppConnection userId={user.id} businessId={context.business.id} branchId={branch.id} branchName={branch.name} />
        : <SettingsCard title="Conexión de WhatsApp"><p>Para vincular o desconectar WhatsApp, inicia sesión con la cuenta administrativa del local.</p></SettingsCard>}
    </SettingsStateProvider>
    {blocker.state === "blocked" && <SettingsConfirmDialog title="Tienes cambios sin guardar"
      detail="Puedes seguir editando el perfil o descartar los cambios para salir."
      busy={registration.saving} danger confirmLabel="Descartar y salir" onCancel={blocker.reset} onConfirm={blocker.proceed}
      extraAction={registration.save && <button type="button" className="button button-primary" disabled={registration.saving}
        onClick={async () => { if (await registration.save?.()) blocker.proceed(); }}>Guardar y salir</button>} />}
  </section>;
}
