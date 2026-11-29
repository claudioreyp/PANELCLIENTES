import { useMemo } from "react";
import { ApiError } from "../../lib/api";
import { buildAuditActors, needsAuditActorLookup } from "../../lib/security-audit-actors";
import { loadSettings } from "../../lib/settings";
import type { PagedSettings, SecurityAuditEntry, SettingsMember } from "../../types/settings";
import type { AuditFilters } from "./SecurityAuditFilters";
import { useSettingsQuery } from "./SettingsState";

const pageSize = 10;
const emptyEvents: PagedSettings<SecurityAuditEntry> = { items: [], page: 1, page_size: pageSize, total: 0 };
const emptyMembers: PagedSettings<SettingsMember> = { items: [], page: 1, page_size: 100, total: 0 };

// Member filtering is local. Apply the supported branch, date and action filters before paging.
async function loadAllPages<T extends { id: number }>(path: string, empty: PagedSettings<T>, current: () => boolean) {
  const [route, search] = path.split("?");
  const params = new URLSearchParams(search);
  const items = new Map<number, T>();
  for (let page = 1; ; page++) {
    params.set("page", String(page));
    const result = await loadSettings(`${route}?${params}`, empty);
    if (!current() || !result.available) return result;
    for (const item of result.data.items) items.set(item.id, item);
    if (!result.data.items.length || page * result.data.page_size >= result.data.total) {
      return { ...result, data: { ...result.data, items: [...items.values()], total: items.size, page: 1 } };
    }
  }
}

async function loadDirectory(path: string, empty: PagedSettings<SettingsMember>, current: () => boolean) {
  try {
    return await loadAllPages(path, empty, current);
  } catch (error) {
    // Some roles may consult security events but not the staff directory.
    if (error instanceof ApiError && error.status === 403) return { data: empty, available: true, message: null };
    throw error;
  }
}

export function useSecurityAuditHistory(branchId: number, page: number, filters: AuditFilters, choosingMember: boolean) {
  const { member, from, to, category, action } = filters;
  const search = new URLSearchParams({ branch_id: String(branchId), page: String(page), page_size: String(pageSize), critical_only: "true" });
  for (const [key, value] of Object.entries({ from, to, category, action })) if (value) search.set(key, value);
  const path = `/settings/audit?${search}`;
  const normal = useSettingsQuery(member ? null : path, emptyEvents, { keepPreviousData: true });

  const selecting = Boolean(member) || (choosingMember && normal.available);
  search.set("page", "1");
  search.set("page_size", "100");
  const fullPath = `/settings/audit?${search}`;
  const full = useSettingsQuery(selecting ? fullPath : null, emptyEvents, { load: loadAllPages });
  const primary = member ? full : normal;
  const events = primary.available && selecting && full.available ? full.data.items : primary.data.items;
  const lookup = primary.available && (selecting || events.some(needsAuditActorLookup));
  const directory = useSettingsQuery(lookup ? `/settings/members?branch_id=${branchId}&page_size=100&include_archived=true` : null,
    emptyMembers, { load: loadDirectory });
  const roster = directory.data.items;
  const basicActors = useMemo(() => buildAuditActors(events, roster, []), [events, roster]);
  const needsPins = lookup && !directory.loading && events.some(entry =>
    basicActors.needsPinLink(entry) && (selecting || needsAuditActorLookup(entry)));
  const pins = useSettingsQuery(needsPins ? `/settings/audit?branch_id=${branchId}&action=settings.device.pin_login&page_size=100` : null,
    emptyEvents, { load: loadAllPages });
  const linkedActors = useMemo(() => pins.data.items.length ? buildAuditActors(events, roster, pins.data.items) : basicActors,
    [events, roster, pins.data.items, basicActors]);

  // A confirmed email tying an account to a member can be recorded on a different
  // action. Narrowing the list must not lose that link or merge people by name.
  const checkOtherEvents = selecting && full.available && Boolean(category || action || from || to)
    && (!needsPins || pins.available) && roster.some(person => person.email_status === "confirmed")
    && events.some(entry => entry.actor_id && !entry.actor_id.startsWith("staff:") && linkedActors.needsPinLink(entry));
  const evidence = useSettingsQuery(checkOtherEvents ? `/settings/audit?branch_id=${branchId}&critical_only=true&page_size=100` : null,
    emptyEvents, { load: loadAllPages });
  const actors = useMemo(() => evidence.available ? buildAuditActors(events, roster, pins.data.items, evidence.data.items) : linkedActors,
    [events, roster, pins.data.items, evidence.available, evidence.data.items, linkedActors]);
  const optionsLoading = (selecting && full.loading) || (lookup && directory.loading)
    || (needsPins && pins.loading) || (checkOtherEvents && evidence.loading);
  const optionsError = (choosingMember && !primary.available && primary.error)
    || (selecting && (full.error || full.notice)) || (lookup && (directory.error || directory.notice))
    || (needsPins && (pins.error || pins.notice)) || (checkOtherEvents && (evidence.error || evidence.notice)) || null;
  const matches = useMemo(() => member ? full.data.items.filter(entry => actors.matches(entry, member)) : [],
    [member, full.data.items, actors]);
  const membersReady = (!lookup || directory.available) && (!needsPins || pins.available) && (!checkOtherEvents || evidence.available);
  const currentPage = member ? Math.min(page, Math.max(1, Math.ceil(matches.length / pageSize))) : normal.data.page;
  const offset = (currentPage - 1) * pageSize;
  function retryOptions() {
    if (choosingMember && !member && !normal.available && normal.error) void normal.reload();
    if (selecting && (full.error || full.notice)) void full.reload();
    if (lookup && (directory.error || directory.notice)) void directory.reload();
    if (needsPins && (pins.error || pins.notice)) void pins.reload();
    if (checkOtherEvents && (evidence.error || evidence.notice)) void evidence.reload();
  }
  function refresh() {
    if (member || page === 1) void primary.reload();
    if (choosingMember && !member && normal.available) void full.reload();
    if (lookup) void directory.reload();
    if (needsPins) void pins.reload();
    if (checkOtherEvents) void evidence.reload();
  }
  return {
    primary, refreshPath: member ? fullPath : path, refresh,
    actors, optionsLoading, optionsError, retryOptions,
    items: member ? (membersReady ? matches.slice(offset, offset + pageSize) : []) : normal.data.items,
    pageSize, currentPage, total: member ? matches.length : normal.data.total,
  };
}
