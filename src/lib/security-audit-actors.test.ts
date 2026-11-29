import { describe, expect, it, vi } from "vitest";
import type { PagedSettings, SecurityAuditEntry, SettingsMember } from "../types/settings";
import * as apiClient from "./api";
import { loadSettings } from "./settings";
import { buildAuditActors, needsAuditActorLookup } from "./security-audit-actors";

const member: SettingsMember = {
  id: 4, first_name: "Chamo", last_name: "Chamo", email: "chamo@example.test",
  email_access: true, email_status: "confirmed", roles: ["cashier"], branch_ids: [1],
  active: true, all_branches: false, version: 1,
};

function event(actor: string | null, name: string): SecurityAuditEntry {
  return { id: 1, actor_id: actor, actor_name: name, action: "cash.cut_created", occurred_at: "2026-11-20" };
}

function login(actor: string, staff: number, name: string): SecurityAuditEntry {
  return { ...event(actor, name), action: "settings.device.pin_login", login_staff_id: staff };
}

describe("security audit actors", () => {
  it("reads the account ID and accepts a staff ID only from the PIN sign-in record", async () => {
    const raw = { actor_id: "auth-a", actor_display_name: "Chamo Chamo", payload: { staff_member_id: 4 } };
    const request = vi.spyOn(apiClient, "api").mockResolvedValue({ page: 1, page_size: 10, total: 2, items: [
      { ...raw, id: 1, action: "settings.device.pin_login" },
      { ...raw, id: 2, action: "cash.cut_created", payload: { staff_member_id: 67 } },
    ] });
    try {
      const result = await loadSettings<PagedSettings<SecurityAuditEntry>>("/settings/audit?branch_id=1",
        { items: [], page: 1, page_size: 10, total: 0 });
      const [signIn, cut] = result.data.items;
      expect(signIn).toMatchObject({ actor_id: "auth-a", login_staff_id: 4 });
      expect(cut.actor_id).toBe("auth-a");
      expect(cut.login_staff_id).toBeUndefined();
      expect(buildAuditActors([cut], [], [signIn]).matches(cut, "staff:67")).toBe(false);
    } finally {
      request.mockRestore();
    }
  });

  it("resolves PIN-only and authenticated account sessions to one member while retaining the event's historical name", () => {
    const pin = event("staff:4", "Usuario a8f90d12");
    const account = event("auth-a", "Usuario no registrado");
    const beforeRename = event("auth-a", "Chamo Anterior");
    const actors = buildAuditActors([pin, account, beforeRename], [member], [login("auth-a", 4, "Chamo Chamo")]);
    expect(actors.options).toEqual([{ value: "staff:4", label: "Chamo Chamo" }]);
    expect(actors.nameFor(pin)).toBe("Chamo Chamo");
    expect(actors.nameFor(account)).toBe("Chamo Chamo");
    expect(actors.nameFor(beforeRename)).toBe("Chamo Anterior");
    expect(actors.matches(account, "staff:4")).toBe(true);
    expect(actors.matches(pin, "auth-a")).toBe(true);
    expect(actors.needsPinLink(pin)).toBe(false);
  });

  it("uses an observed unique account email and never links two accounts sharing the address", () => {
    const eventWithEmail = event("auth-a", "Chamo@Example.Test");
    const old = event("auth-a", "Chamo Chamo");
    const known = buildAuditActors([eventWithEmail, old], [member], []);
    expect(known.nameFor(eventWithEmail)).toBe("Chamo Chamo");
    expect(known.matches(old, "staff:4")).toBe(true);
    const conflicting = buildAuditActors([eventWithEmail, event("auth-b", "chamo@example.test")], [member], []);
    expect(conflicting.matches(eventWithEmail, "staff:4")).toBe(false);
    expect(conflicting.matches(eventWithEmail, "auth-b")).toBe(false);
  });

  it("shows distinct choices for homonyms and checks PIN evidence before connecting a historical account", () => {
    const otherMember = { ...member, id: 5, email: "otro@example.test" };
    const unknownAccount = event("auth-original", "Chamo Chamo");
    const actors = buildAuditActors([unknownAccount], [member, otherMember], []);
    expect(actors.matches(unknownAccount, "staff:4")).toBe(false);
    expect(actors.matches(unknownAccount, "staff:5")).toBe(false);
    expect(actors.needsPinLink(unknownAccount)).toBe(true);
    expect(new Set(actors.options.map(option => option.label)).size).toBe(3);
    const resolved = buildAuditActors([unknownAccount], [member, otherMember], [login("auth-original", 5, "Chamo Chamo")]);
    expect(resolved.options).toHaveLength(2);
    expect(resolved.matches(unknownAccount, "staff:5")).toBe(true);
    expect(resolved.matches(unknownAccount, "staff:4")).toBe(false);
    const renamed = event("other-account", "Nombre histórico");
    expect(buildAuditActors([renamed], [member], []).needsPinLink(renamed)).toBe(true);
  });

  it("recovers names from branch PIN events without access to the directory, including archived authors", () => {
    const pin = event("staff:4", "Usuario adbe7613");
    const unknown = event("staff:7", "Usuario 9abcde88");
    const actors = buildAuditActors([pin, unknown], [], [login("staff:4", 4, "Chamo Chamo"), login("staff:9", 9, "Sin acciones")]);
    expect(actors.nameFor(pin)).toBe("Chamo Chamo");
    expect(actors.nameFor(unknown)).toBe("Usuario no registrado");
    expect(actors.options.map(option => option.value).sort()).toEqual(["staff:4", "staff:7"]);
    expect(actors.needsPinLink(pin)).toBe(false);
    expect(actors.needsPinLink(unknown)).toBe(true);
  });

  it("includes active members with no events and archived members only when they have events", () => {
    const members = [member, { ...member, active: false, id: 7 }, { ...member, active: false, id: 8 }];
    const actors = buildAuditActors([event("staff:7", "Chamo Anterior")], members, []);
    expect(actors.options.map(option => option.value).sort()).toEqual(["staff:4", "staff:7"]);
  });

  it("does not assign missing authors or system operations to a staff member", () => {
    const recorded = event(null, "Chamo Chamo");
    const system = event("system", "Sistema");
    const unknownAccount = event("auth-a", "Usuario no registrado");
    const actors = buildAuditActors([recorded, system, unknownAccount], [member], []);
    expect(actors.nameFor(recorded)).toBe("Chamo Chamo");
    expect(actors.matches(recorded, "staff:4")).toBe(false);
    expect(actors.options.some(option => option.value === "system")).toBe(false);
    expect(actors.nameFor(unknownAccount)).toBe("Usuario no registrado");
    expect(needsAuditActorLookup(unknownAccount)).toBe(true);
    expect(needsAuditActorLookup(system)).toBe(false);
  });
});
