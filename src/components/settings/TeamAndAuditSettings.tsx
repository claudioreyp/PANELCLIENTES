import { Eye, EyeOff, UserPlus } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { archiveSettingsResource, memberInvitationFeedback, saveSettings, settingsErrorMessage, settingsIdempotencyKey } from "../../lib/settings";
import { api } from "../../lib/api";
import { recoveryPasswordHelp, recoveryPasswordIssue } from "../../lib/password-recovery";
import { useTenant } from "../../lib/tenant";
import type { PosDevice, SettingsMember, SettingsMembers, MemberSaveResult, StaffRole } from "../../types/settings";
import {
  SettingsActionMenu, SettingsCard, SettingsConfirmDialog, SettingsDrawer, SettingsFeedback, SettingsPagination,
  SettingsSectionHeader, SettingsSkeleton, SettingsSwitch, SettingsTable,
} from "./SettingsPrimitives";
import { useDirtyRegistration, useSettingsDraft, useSettingsEnabled, useSettingsQuery } from "./SettingsState";
import { PinEditor } from "./PinEditor";
import { DeviceSettings } from "./DeviceSettings";
import { MemberRoles, memberRoleName } from "./MemberRoles";
import "./member-settings.css";

type MemberDraft = Omit<SettingsMember, "id" | "version"> & {
  id?: number; version?: number; pin: string; initialPassword: string;
};
type Register = NonNullable<SettingsMembers["cash_registers"]>[number];
type Feedback = { success: string | null; notice: string | null };

function blankMember(branchId: number): MemberDraft {
  return { first_name: "", last_name: "", email: null, email_access: false, roles: [],
    branch_ids: branchId ? [branchId] : [], cash_register_ids: [], all_branches: false, active: true,
    pin: "", initialPassword: "" };
}

function needsRegister(roles: StaffRole[]) {
  return roles.includes("cashier") || roles.includes("waiter");
}

function selectedRegisters(branches: number[], registers: Register[], selected: number[]) {
  return branches.flatMap(branchId => {
    const options = registers.filter(register => register.branch_id === branchId);
    return options.filter(register => options.length === 1 || selected.includes(register.id)).map(register => register.id);
  });
}

export function MembersSettings() {
  const { branch, context } = useTenant();
  const enabled = useSettingsEnabled();
  const [page, setPage] = useState(1);
  const [all, setAll] = useState(false);
  const filter = all ? "" : `branch_id=${branch?.id ?? 0}&`;
  const members = useSettingsQuery<SettingsMembers>(`/settings/members?${filter}page=${page}&page_size=10`, { items: [], page, page_size: 10, total: 0 });
  const devices = useSettingsQuery<PosDevice[]>(`/settings/devices?branch_id=${branch?.id || 0}`, []);
  const { draft, setDraft, openDraft, dirty } = useSettingsDraft<MemberDraft>();
  const [saving, setSaving] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [archiveTarget, setArchiveTarget] = useState<SettingsMember | null>(null);
  const [savedMessage, setSavedMessage] = useState<string | null>(null);
  const [invitationFeedback, setInvitationFeedback] = useState<Feedback>({ success: null, notice: null });
  const [emailActionMessage, setEmailActionMessage] = useState<string | null>(null);
  const saveAttempt = useRef<{ draft: MemberDraft; key: string } | null>(null);
  const mailAttempt = useRef<{ path: string; key: string } | null>(null);
  const archiveKey = useRef("");
  const errorBox = useRef<HTMLDivElement>(null);
  const busy = useRef(false);
  const capabilities = members.data.capabilities;
  const assignable = (capabilities?.assignable_roles ?? []).filter(role => role !== "administrator" || capabilities?.can_manage_admins);
  const editing = members.data.items.find(member => member.id === draft?.id);
  const selfRestricted = Boolean(editing?.is_current_user && !capabilities?.can_manage_admins);
  const canCreate = Boolean(capabilities && assignable.length);
  const canSave = enabled && members.available && !members.loading && (draft?.id ? editing?.capabilities?.can_edit === true : canCreate);
  const branches = context?.branches ?? [];
  const localStaff = draft && !draft.id && draft.roles.some(role => ["cashier", "waiter", "dispatcher"].includes(role));
  const branchIds = localStaff ? (branch ? [branch.id] : [])
    : draft?.all_branches ? branches.map(item => item.id) : draft?.branch_ids ?? [];
  const registers = members.data.cash_registers ?? [];
  const cashRole = needsRegister(draft?.roles ?? []);
  const cashIds = cashRole ? selectedRegisters(branchIds, registers, draft?.cash_register_ids ?? []) : [];
  const address = draft?.email?.trim().toLowerCase() ?? "";
  const invite = Boolean(draft?.email_access && (!editing?.email_access || editing.requires_initial_password || address !== editing.email?.trim().toLowerCase()));
  const passwordIssue = invite && draft ? recoveryPasswordIssue(draft.initialPassword) : null;
  const requiresPin = !draft?.id || draft.pin_configured === false;
  const invalid = !draft || !draft.first_name.trim() || !draft.last_name.trim() || !branchIds.length ||
    ((requiresPin || Boolean(draft.pin)) && !/^\d{4}$/.test(draft.pin)) ||
    (draft.email_access && (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(address) || Boolean(passwordIssue))) ||
    (cashRole && branchIds.some(id => !registers.some(register => register.branch_id === id && cashIds.includes(register.id))));
  useDirtyRegistration({ dirty: false, saving, save: null });
  useEffect(() => {
    if (formError && errorBox.current) {
      errorBox.current.scrollIntoView?.({ block: "nearest" });
      errorBox.current.focus({ preventScroll: true });
    }
  }, [formError]);
  function open(value: MemberDraft) {
    saveAttempt.current = null;
    mailAttempt.current = null;
    setShowPassword(false); setFormError(null); setEmailActionMessage(null); openDraft(value);
  }
  function closeDraft() {
    saveAttempt.current = null;
    mailAttempt.current = null;
    setDraft(null); setFormError(null); setEmailActionMessage(null); setShowPassword(false);
  }
  function updateBranches(next: number[], every: boolean) {
    if (!draft) return;
    setDraft({ ...draft, all_branches: every, branch_ids: next,
      cash_register_ids: selectedRegisters(next, registers, draft.cash_register_ids ?? []) });
  }

  async function persistMember() {
    if (!draft || invalid || !canSave || busy.current) return;
    busy.current = true; setSaving(true); setFormError(null); setSavedMessage(null);
    setInvitationFeedback({ success: null, notice: null });
    if (saveAttempt.current?.draft !== draft) saveAttempt.current = { draft, key: settingsIdempotencyKey("member-save") };
    try {
      const path = draft.id ? `/settings/members/${draft.id}` : "/settings/members";
      const payload = {
        first_name: draft.first_name.trim(), last_name: draft.last_name.trim(), email: draft.email_access ? address : null,
        email_access: draft.email_access, roles: draft.roles, branch_ids: branchIds, cash_register_ids: cashIds,
        ...(draft.pin ? { pin: draft.pin } : {}), ...(invite ? { initial_password: draft.initialPassword } : {}),
        ...(draft.id ? { expected_version: draft.version || 1 } : {}),
      };
      const saved = await saveSettings<typeof payload, MemberSaveResult>(path, payload, draft.id ? "PATCH" : "POST", saveAttempt.current.key);
      setSavedMessage(draft.id ? "Los cambios del miembro se guardaron." : "El miembro se guardó correctamente.");
      setInvitationFeedback(memberInvitationFeedback(saved, invite));
      closeDraft();
      await members.reload(true);
    } catch (caught) { setFormError(settingsErrorMessage(caught, "No se pudo guardar el miembro.")); }
    finally { busy.current = false; setSaving(false); }
  }

  async function emailAction(action: "resend-confirmation" | "request-password-reset") {
    if (!editing || busy.current || !canSave) return;
    busy.current = true; setSaving(true); setFormError(null); setEmailActionMessage(null);
    const path = `/settings/members/${editing.id}/${action}`;
    if (mailAttempt.current?.path !== path) mailAttempt.current = { path, key: settingsIdempotencyKey(action) };
    try {
      const result = await api<{ delivery_status?: string; invitation?: { delivery_status?: string } }>(path, {
        method: "POST", idempotencyKey: mailAttempt.current.key,
      });
      mailAttempt.current = null;
      const delivered = result.delivery_status ?? result.invitation?.delivery_status;
      if (delivered !== "sent") throw new Error("No se pudo confirmar el envío. Vuelve a intentarlo.");
      setEmailActionMessage(action === "resend-confirmation" ? "Se envió un nuevo correo de confirmación." : "Se envió al titular un correo para cambiar su contraseña.");
    } catch (caught) { setFormError(settingsErrorMessage(caught, "No se pudo enviar el correo.")); }
    finally { busy.current = false; setSaving(false); }
  }

  async function archiveMember() {
    if (!archiveTarget?.capabilities?.can_archive || busy.current || !enabled) return;
    busy.current = true; setSaving(true); setFormError(null); setSavedMessage(null);
    setInvitationFeedback({ success: null, notice: null });
    try {
      await archiveSettingsResource(`/settings/members/${archiveTarget.id}`, archiveTarget.version, archiveKey.current);
      setArchiveTarget(null); setSavedMessage("Se eliminó el acceso del miembro. Su historial se conserva.");
      if (page > 1 && members.data.items.length === 1) setPage(page - 1);
      else await members.reload(true);
    } catch (caught) { setFormError(settingsErrorMessage(caught, "No se pudo eliminar el miembro.")); }
    finally { busy.current = false; setSaving(false); }
  }

  if (members.loading && !members.data.items.length && !draft) return <><SettingsSectionHeader title="Miembros y permisos" /><SettingsSkeleton rows={5} /></>;
  return <div className="settings-section-stack">
    <SettingsSectionHeader title="Miembros y permisos" />
    <SettingsFeedback notice={members.notice || devices.notice} error={members.error || devices.error || (!draft && !archiveTarget ? formError : null)} success={savedMessage} />
    <SettingsFeedback {...invitationFeedback} />
    {!capabilities && <SettingsFeedback notice="No se pudieron verificar los permisos para administrar miembros. Actualiza la sección." />}
    <SettingsCard>
      <div className="settings-card-toolbar"><div><h3>Miembros</h3><p>Administra a tu equipo y sus permisos por sucursal.</p></div>
        <button className="button button-primary" type="button" disabled={!enabled || !members.available || members.loading || !canCreate} onClick={() => open(blankMember(branch?.id || 0))}><UserPlus />Nuevo miembro</button>
      </div>
      <div className="member-filters" role="group" aria-label="Filtrar miembros">{[true, false].map(value =>
        <button key={String(value)} className="button button-secondary" type="button" aria-pressed={all === value}
          onClick={() => { setPage(1); setAll(value); }}>{value ? "Todos" : "Sucursal actual"}</button>)}</div>
      {members.data.items.length > 0 ? <><SettingsTable label="Miembros y permisos">
        <thead><tr><th>Nombre de miembro</th><th>Sucursales</th><th>Roles</th><th>Correo</th><th aria-label="Acciones" /></tr></thead>
        <tbody>{members.data.items.map(member => <tr key={member.id}>
          <td data-label="Miembro"><strong>{member.first_name} {member.last_name}</strong>{member.is_current_user && <span className="settings-you-chip">Tú</span>}</td>
          <td data-label="Sucursales">{member.all_branches || (member.roles.includes("owner") && branches.every(item => member.branch_ids.includes(item.id))) ? "Todas" : member.branch_ids.length}</td>
          <td data-label="Roles">{member.roles.map(memberRoleName).join(", ") || "Sin roles"}</td>
          <td data-label="Correo">{member.email_access && member.email ? <>{member.email}{member.email_status === "pending" && <small className="member-email-pending">Correo no confirmado</small>}</> : "Sin correo"}</td>
          <td><SettingsActionMenu archiveLabel="Eliminar" editDisabled={!member.capabilities?.can_edit || members.loading}
            archiveDisabled={!member.capabilities?.can_archive || members.loading}
            onEdit={() => open({ ...member, all_branches: Boolean(member.all_branches), pin: "", initialPassword: "" })}
            onArchive={() => { archiveKey.current = settingsIdempotencyKey("member-archive"); setFormError(null); setArchiveTarget(member); }} /></td>
        </tr>)}</tbody></SettingsTable>
        <SettingsPagination page={members.data.page || page} pageSize={members.data.page_size || 10} total={members.data.total} onPage={setPage} noun="miembros" />
      </> : <div className="settings-inline-empty">Aún no hay miembros para esta selección.</div>}
    </SettingsCard>
    <DeviceSettings branchId={branch?.id || 0} devices={devices.data} canManage={members.available && devices.available && Boolean(capabilities)} onChange={() => void devices.reload(true)} />
    {draft && <SettingsDrawer title={draft.id ? "Editar miembro" : "Agrega un miembro"} dirty={dirty} busy={saving} onClose={closeDraft}
      footer={requestClose => <><button className="button button-secondary" type="button" disabled={saving} onClick={requestClose}>Cancelar</button>
        <button className="button button-primary" type="button" disabled={Boolean(invalid) || saving || !canSave} onClick={() => void persistMember()}>{saving ? "Guardando..." : draft.id ? "Guardar cambios" : "Agregar miembro"}</button></>}>
      <div className="settings-drawer-form member-form">
        {formError && <div ref={errorBox} tabIndex={-1}><SettingsFeedback error={formError} /></div>}
        <div className="settings-form-grid">
          <label>Nombre(s)<input required data-dialog-initial-focus value={draft.first_name} onChange={event => setDraft({ ...draft, first_name: event.target.value })} /></label>
          <label>Apellidos<input required value={draft.last_name} onChange={event => setDraft({ ...draft, last_name: event.target.value })} /></label>
        </div>
        <PinEditor value={draft.pin} onChange={pin => setDraft({ ...draft, pin })} preserveExisting={!requiresPin} disabled={saving || !canSave} />
        <SettingsSwitch checked={draft.email_access} onChange={email_access => setDraft({ ...draft, email_access, initialPassword: "" })}
          label="Acceso con correo electrónico" description="Permite que el miembro inicie sesión con correo y contraseña." />
        {draft.email_access && <>
          <label>Correo electrónico<input type="email" required autoComplete="off" value={draft.email || ""} onChange={event => setDraft({ ...draft, email: event.target.value })} /></label>
          {invite ? <>
            <p className="member-email-note">El trabajador recibirá un enlace y un código para confirmar {address || "su correo electrónico"}.</p>
            <div><label htmlFor="member-initial-password">Contraseña inicial</label><span className="member-password"><input id="member-initial-password" type={showPassword ? "text" : "password"} required autoComplete="new-password"
              aria-describedby="member-password-help" value={draft.initialPassword} onChange={event => setDraft({ ...draft, initialPassword: event.target.value })} />
              <button type="button" aria-label={showPassword ? "Ocultar contraseña" : "Mostrar contraseña"} onClick={() => setShowPassword(!showPassword)}>{showPassword ? <EyeOff /> : <Eye />}</button></span></div>
            <small id="member-password-help">{passwordIssue && draft.initialPassword ? passwordIssue : recoveryPasswordHelp} Si ya tiene cuenta, usará su contraseña habitual.</small>
          </> : editing?.email_status && editing.email_status !== "disabled" && <button className="button button-secondary" type="button" disabled={saving || !canSave}
            onClick={() => void emailAction(editing.email_status === "confirmed" ? "request-password-reset" : "resend-confirmation")}>
            {editing.email_status === "confirmed" ? "Enviar cambio de contraseña" : "Reenviar confirmación"}</button>}
          {emailActionMessage && <p role="status">{emailActionMessage}</p>}
        </>}
        <div className="settings-divider" />
        <MemberRoles roles={draft.roles} assignable={assignable} locked={selfRestricted ? assignable.filter(role => !editing?.roles.includes(role)) : []}
          onChange={roles => setDraft({ ...draft, roles, cash_register_ids: needsRegister(roles) ? cashIds : [] })} />
        <div className="settings-divider" />
        <fieldset className="settings-branch-access"><legend>Sucursales con acceso</legend>
          {localStaff && <span>{branch?.name}</span>}
          {!localStaff && branches.length > 1 && <label><input type="checkbox" checked={draft.all_branches}
            disabled={selfRestricted && branches.some(item => !editing?.branch_ids.includes(item.id))}
            onChange={event => updateBranches(event.target.checked ? branches.map(item => item.id) : [branch?.id ?? branches[0].id], event.target.checked)} />Todas las sucursales</label>}
          {!localStaff && !draft.all_branches && branches.map(item => <label key={item.id}><input type="checkbox" checked={branchIds.includes(item.id)}
            disabled={branches.length === 1 || (selfRestricted && !editing?.branch_ids.includes(item.id))}
            onChange={event => updateBranches(event.target.checked ? [...branchIds, item.id] : branchIds.filter(id => id !== item.id), false)} />{item.name}</label>)}
        </fieldset>
        {cashRole && <fieldset className="settings-branch-access member-registers"><legend>Cajas asignadas</legend>
          {branches.filter(item => branchIds.includes(item.id)).map(item => {
            const options = registers.filter(register => register.branch_id === item.id);
            return <div key={item.id}><strong>{item.name}</strong>
              {options.length ? options.map(option => <label key={option.id}><input type="checkbox" checked={cashIds.includes(option.id)}
                disabled={options.length === 1} onChange={event => setDraft({ ...draft, cash_register_ids: event.target.checked ? [...cashIds, option.id] : cashIds.filter(id => id !== option.id) })} />{option.name}</label>)
                : <small>Esta sucursal necesita una caja activa para asignar este rol.</small>}</div>;
          })}
        </fieldset>}
      </div>
    </SettingsDrawer>}
    {archiveTarget && <SettingsConfirmDialog title={`Eliminar miembro «${archiveTarget.first_name} ${archiveTarget.last_name}»`}
      detail="Perderá el acceso por PIN y correo. Sus pedidos, cobros e historial seguirán disponibles." confirmLabel="Eliminar" cancelLabel="Cancelar" danger busy={saving}
      error={formError} onCancel={() => { setArchiveTarget(null); setFormError(null); }} onConfirm={() => void archiveMember()} />}
  </div>;
}

export { SecurityAuditSettings } from "./SecurityAuditSettings";
