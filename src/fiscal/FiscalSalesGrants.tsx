import { useRef, useState } from "react";
import { SettingsCard, SettingsFeedback, SettingsSwitch } from "../components/settings/SettingsPrimitives";
import { useDirtyRegistration, useSettingsEnabled, useSettingsQuery } from "../components/settings/SettingsState";
import { fiscalApi } from "./api";

type Member = { id: number; name: string; version: number; enabled: boolean };

export default function FiscalSalesGrants({ branchName }: { branchName: string }) {
  const enabled = useSettingsEnabled();
  const grants = useSettingsQuery<{ items: Member[] }>("/fiscal/sales-grants", { items: [] });
  const [saving, setSaving] = useState<number | null>(null);
  const [error, setError] = useState("");
  const guard = useRef(false);
  useDirtyRegistration({ dirty: false, saving: saving !== null, save: null });

  async function change(member: Member, next: boolean) {
    if (!enabled || guard.current) return;
    guard.current = true;
    setSaving(member.id);
    setError("");
    try {
      await fiscalApi("/sales-grants/" + member.id, { method: "PUT",
        body: JSON.stringify({ enabled: next, expected_version: member.version }) });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "No se pudo confirmar el cambio de permiso.");
    } finally {
      try { await grants.reload(true); } finally { guard.current = false; setSaving(null); }
    }
  }
  return <SettingsCard title="Emisión de boletas y facturas" description={`Los cajeros emiten desde sus cajas asignadas en ${branchName}. También puedes autorizar a un mesero para sus pedidos.`}>
    <SettingsFeedback error={error || grants.error} notice={grants.notice} />
    {grants.loading ? <p role="status">Cargando miembros…</p> :
      grants.available && !grants.data.items.length && <p>No hay meseros pendientes de configurar en esta sucursal.</p>}
    {grants.data.items.map(member => <SettingsSwitch key={member.id} label={member.name} checked={member.enabled}
      busy={saving === member.id} disabled={!enabled || !grants.available || grants.loading || saving !== null}
      onChange={next => void change(member, next)} />)}
  </SettingsCard>;
}
