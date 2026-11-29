import type { SecurityAuditEntry, SettingsMember } from "../types/settings";

const unknownActor = "Usuario no registrado";

function emailKey(name: string) {
  return /^[^\s@]+@[^\s@]+$/.test(name) ? name.toLowerCase() : "";
}

function recordedName(entry: SecurityAuditEntry) {
  const name = entry.actor_name.trim();
  if (!name || name === unknownActor || /^Usuario [0-9a-f]{8}$/i.test(name) || /^staff:\d+$/.test(name)) return "";
  return name;
}

export function needsAuditActorLookup(entry: SecurityAuditEntry) {
  return Boolean(entry.actor_id && entry.actor_id !== "system" && (!recordedName(entry) || emailKey(entry.actor_name)));
}

// A repeated key with different values cannot establish an identity.
function recordUnique(map: Map<string, string | null>, key: string, value: string) {
  if (!map.has(key)) map.set(key, value);
  else if (map.get(key) !== value) map.set(key, null);
}

export function buildAuditActors(entries: SecurityAuditEntry[], members: SettingsMember[], pinLogins: SecurityAuditEntry[], emailEvidence: SecurityAuditEntry[] = []) {
  const staffNames = new Map<string, string>();
  const staffEmails = new Map<string, string>();
  const memberByEmail = new Map<string, string | null>();
  for (const member of members) {
    const key = "staff:" + member.id;
    staffNames.set(key, [member.first_name, member.last_name].filter(Boolean).join(" ").trim());
    const email = emailKey(member.email?.trim() || "");
    if (email && member.email_access && member.email_status === "confirmed") {
      staffEmails.set(key, email);
      recordUnique(memberByEmail, email, key);
    }
  }

  const staffByActor = new Map<string, string | null>();
  const loginNames = new Map<string, string>();
  for (const login of pinLogins) {
    if (login.action !== "settings.device.pin_login" || !login.login_staff_id || !login.actor_id || login.actor_id === "system") continue;
    const staff = "staff:" + login.login_staff_id;
    recordUnique(staffByActor, login.actor_id, staff);
    const name = recordedName(login);
    if (name && !emailKey(name) && !loginNames.has(staff)) loginNames.set(staff, name);
  }

  const actorByEmail = new Map<string, string | null>();
  for (const entry of emailEvidence.concat(entries)) {
    const email = emailKey(entry.actor_name);
    if (entry.actor_id && entry.actor_id !== "system" && email) recordUnique(actorByEmail, email, entry.actor_id);
  }
  const emailLinks = new Map<string, string | null>();
  for (const [email, actor] of actorByEmail) {
    const staff = memberByEmail.get(email);
    if (actor && staff && !actor.startsWith("staff:") && !staffByActor.has(actor)) recordUnique(emailLinks, actor, staff);
  }
  function keyFor(actor: string) {
    return actor.startsWith("staff:") ? actor : staffByActor.get(actor) || emailLinks.get(actor) || actor;
  }

  // Audit pages arrive newest first. Keep the first readable snapshot for an account
  // when another event for that same account only contains a technical label.
  const snapshotNames = new Map<string, string>();
  for (const entry of entries) {
    const name = recordedName(entry);
    if (!entry.actor_id || !name || emailKey(name)) continue;
    const key = keyFor(entry.actor_id);
    if (!snapshotNames.has(key)) snapshotNames.set(key, name);
  }
  function nameFor(entry: SecurityAuditEntry) {
    const recorded = recordedName(entry);
    if (recorded && !emailKey(recorded)) return recorded;
    if (entry.actor_id === "system") return "Sistema";
    const key = keyFor(entry.actor_id || "");
    return staffNames.get(key) || loginNames.get(key) || snapshotNames.get(key) || recorded || unknownActor;
  }

  const names = new Map<string, string>();
  for (const member of members) {
    const key = "staff:" + member.id;
    if (member.active) names.set(key, staffNames.get(key) || unknownActor);
  }
  for (const entry of entries) {
    if (!entry.actor_id || entry.actor_id === "system") continue;
    const key = keyFor(entry.actor_id);
    if (!names.has(key)) names.set(key, staffNames.get(key) || nameFor(entry));
  }
  const counts = new Map<string, number>();
  for (const name of names.values()) {
    const lower = name.toLocaleLowerCase("es");
    counts.set(lower, (counts.get(lower) || 0) + 1);
  }
  const accountKeys = [...names.keys()].filter(key => !key.startsWith("staff:")).sort();
  const accountNumbers = new Map(accountKeys.map((key, index) => [key, index + 1]));
  const hasStaffAccounts = names.size > accountKeys.length;
  const options = Array.from(names, ([value, name]) => {
    const label = name || unknownActor;
    if (counts.get(name.toLocaleLowerCase("es")) === 1) return { value, label };
    const email = staffEmails.get(value);
    const hint = email && memberByEmail.get(email) === value ? email
      : value.startsWith("staff:") ? "Miembro #" + value.slice(6) : "Cuenta del historial " + accountNumbers.get(value);
    return { value, label: label + " · " + hint };
  }).sort((a, b) => a.label.localeCompare(b.label, "es", { numeric: true }));

  return {
    options,
    nameFor,
    needsPinLink(entry: SecurityAuditEntry) {
      if (!entry.actor_id || entry.actor_id === "system") return false;
      const key = keyFor(entry.actor_id);
      if (staffNames.get(key) || loginNames.has(key)) return false;
      const name = nameFor(entry);
      if (name === unknownActor || emailKey(name)) return true;
      // A member may have changed name since the event. A PIN record can link
      // the historical account even when the roster has a different name today.
      return !key.startsWith("staff:") && hasStaffAccounts;
    },
    matches: (entry: SecurityAuditEntry, member: string) =>
      Boolean(entry.actor_id && entry.actor_id !== "system" && keyFor(entry.actor_id) === keyFor(member)),
  };
}
