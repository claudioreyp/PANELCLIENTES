export type VoiceEventState = "baseline" | "attempting" | "played" | "blocked" | "unknown";
export type VoiceState = {
  version: 1;
  initialized: boolean;
  enabled: boolean;
  mutedOrderIds: number[];
  events: Record<string, { state: VoiceEventState; attemptId?: string }>;
};
export type VoiceClaim = { attemptId: string; keys: string[] };
export type VoiceOutcome = "played" | "blocked" | "unknown";
export type VoiceScope = { businessId: number; branchId: number };
type VoiceStorage = Pick<Storage, "getItem" | "setItem">;
type VoiceLocks = Pick<LockManager, "request">;
export type VoiceLedgerOptions = {
  storage?: VoiceStorage | null;
  locks?: VoiceLocks | null;
  createAttemptId?: () => string;
};

const ERROR = "No se pudo guardar el control de los avisos por voz. Los avisos visuales siguen disponibles; revisa el almacenamiento y vuelve a activar el sonido.";
export class VoiceLedgerError extends Error {
  constructor() { super(ERROR); this.name = "VoiceLedgerError"; }
}

const STATES: VoiceEventState[] = ["baseline", "attempting", "played", "blocked", "unknown"];
const fresh = (): VoiceState => ({ version: 1, initialized: false, enabled: false, mutedOrderIds: [], events: {} });
const object = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const positiveId = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value > 0;
const validAttemptId = (value: unknown): value is string => typeof value === "string" && /^[A-Za-z0-9_.:-]{1,160}$/.test(value);

function validKey(value: unknown): value is string {
  if (typeof value !== "string") return false;
  if (/^summary:[A-Za-z0-9_.:-]{1,160}$/.test(value)) return true;
  const match = /^(?:order|evidence):([1-9]\d*)$/.exec(value);
  return Boolean(match && positiveId(Number(match[1])));
}

function keys(values: string[]): string[] {
  if (!Array.isArray(values) || !values.every(validKey)) throw new VoiceLedgerError();
  return [...new Set(values)];
}

function stateFrom(value: unknown): VoiceState {
  if (!object(value) || value.version !== 1 || typeof value.initialized !== "boolean" || typeof value.enabled !== "boolean"
    || !Array.isArray(value.mutedOrderIds) || !value.mutedOrderIds.every(positiveId) || !object(value.events)
    || Object.keys(value).some(key => !["version", "initialized", "enabled", "mutedOrderIds", "events"].includes(key))) {
    throw new VoiceLedgerError();
  }
  const events: VoiceState["events"] = {};
  for (const [key, entry] of Object.entries(value.events)) {
    if (!validKey(key) || !object(entry) || !STATES.includes(entry.state as VoiceEventState)
      || Object.keys(entry).some(field => field !== "state" && field !== "attemptId")
      || (entry.attemptId !== undefined && !validAttemptId(entry.attemptId))
      || (entry.state !== "baseline" && !validAttemptId(entry.attemptId))) throw new VoiceLedgerError();
    events[key] = { state: entry.state as VoiceEventState, ...(entry.attemptId === undefined ? {} : { attemptId: entry.attemptId }) };
  }
  return { version: 1, initialized: value.initialized, enabled: value.enabled,
    mutedOrderIds: [...new Set(value.mutedOrderIds)], events };
}

/** Only identifiers/preferences are durable. No audio, customer data, or dispatch authority is stored. */
export class VoiceLedger {
  private readonly key: string;
  private readonly options: VoiceLedgerOptions;
  constructor(scope: VoiceScope, options: VoiceLedgerOptions = {}) {
    if (!positiveId(scope.businessId) || !positiveId(scope.branchId)) throw new VoiceLedgerError();
    this.key = `impulsa.order-voice.v1:${scope.businessId}:${scope.branchId}`;
    this.options = options;
  }

  private storage(): VoiceStorage {
    try {
      const storage = Object.hasOwn(this.options, "storage") ? this.options.storage : globalThis.localStorage;
      if (!storage) throw new VoiceLedgerError();
      return storage;
    } catch { throw new VoiceLedgerError(); }
  }

  read(): VoiceState {
    try {
      const raw = this.storage().getItem(this.key);
      return raw === null ? fresh() : stateFrom(JSON.parse(raw));
    } catch { throw new VoiceLedgerError(); }
  }

  private write(state: VoiceState): void {
    try {
      const storage = this.storage(), raw = JSON.stringify(state);
      storage.setItem(this.key, raw);
      if (storage.getItem(this.key) !== raw) throw new VoiceLedgerError();
    } catch { throw new VoiceLedgerError(); }
  }

  private async change<T>(action: () => T): Promise<T> {
    try {
      const locks = Object.hasOwn(this.options, "locks") ? this.options.locks : globalThis.navigator?.locks;
      if (!locks) throw new VoiceLedgerError();
      // This lock encloses synchronous storage only; audio and network never run here.
      return await locks.request(this.key, { mode: "exclusive" }, () => action());
    } catch { throw new VoiceLedgerError(); }
  }

  initialize(mutedOrderIds: number[], pendingKeys: string[]): Promise<VoiceState> {
    if (!Array.isArray(mutedOrderIds) || !mutedOrderIds.every(positiveId)) return Promise.reject(new VoiceLedgerError());
    let pending: string[];
    try { pending = keys(pendingKeys); } catch { return Promise.reject(new VoiceLedgerError()); }
    return this.change(() => {
      const state = this.read();
      if (state.initialized) return state;
      state.initialized = true;
      state.mutedOrderIds = [...new Set(mutedOrderIds)];
      for (const key of pending) state.events[key] = { state: "baseline" };
      this.write(state);
      return state;
    });
  }

  setEnabled(enabled: boolean): Promise<VoiceState> {
    if (typeof enabled !== "boolean") return Promise.reject(new VoiceLedgerError());
    return this.change(() => {
      const state = this.read();
      state.enabled = enabled;
      this.write(state);
      return state;
    });
  }

  claim(eventKeys: string[]): Promise<VoiceClaim | null> {
    let unique: string[];
    try { unique = keys(eventKeys); } catch { return Promise.reject(new VoiceLedgerError()); }
    return this.change(() => {
      const state = this.read();
      if (!state.initialized || !state.enabled) return null;
      const eligible = unique.filter(key => {
        if (key.startsWith("order:") && state.mutedOrderIds.includes(Number(key.slice(6)))) return false;
        const previous = state.events[key];
        return !previous || previous.state === "blocked";
      });
      if (!eligible.length) return null;
      const attemptId = this.options.createAttemptId ? this.options.createAttemptId() : crypto.randomUUID();
      if (!validAttemptId(attemptId) || Object.values(state.events).some(entry => entry.attemptId === attemptId)) throw new VoiceLedgerError();
      for (const key of eligible) state.events[key] = { state: "attempting", attemptId };
      this.write(state); // A durable claim must exist before the caller can play anything.
      return { attemptId, keys: eligible };
    });
  }

  finish(claim: VoiceClaim, outcome: VoiceOutcome): Promise<void> {
    let eventKeys: string[];
    try {
      if (!claim || !validAttemptId(claim.attemptId) || !["played", "blocked", "unknown"].includes(outcome)) throw new VoiceLedgerError();
      eventKeys = keys(claim.keys);
    } catch { return Promise.reject(new VoiceLedgerError()); }
    return this.change(() => {
      const state = this.read();
      let changed = false;
      for (const key of eventKeys) {
        const previous = state.events[key];
        if (previous?.state !== "attempting" || previous.attemptId !== claim.attemptId) continue;
        state.events[key] = { state: outcome, attemptId: claim.attemptId };
        changed = true;
      }
      if (changed) this.write(state);
    });
  }
}
