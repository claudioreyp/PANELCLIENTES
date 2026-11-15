import type { BranchRealtimeNotice } from "./branch-realtime";
import { loadVoiceBaseline, loadVoiceEvent, loadVoicePending, type VoiceCandidate, type VoiceScope } from "./order-voice-data";
import { OrderVoicePlayer, type VoiceClip } from "./order-voice-player";
import { VoiceLedger } from "./order-voice-state";

export type VoiceControlState = {
  enabled: boolean;
  syncing: boolean;
  busy: boolean;
  blocked: boolean;
  error: string | null;
};
export const INITIAL_VOICE_STATE: VoiceControlState = { enabled: false, syncing: false, busy: false, blocked: false, error: null };
type Dependencies = {
  ledger?: VoiceLedger;
  player?: OrderVoicePlayer;
  baseline?: typeof loadVoiceBaseline;
  pending?: typeof loadVoicePending;
  event?: typeof loadVoiceEvent;
};

function soundError(error: unknown) {
  return error instanceof DOMException && error.name === "NotAllowedError"
    ? "El navegador bloqueó el sonido. Actívalo para escuchar los avisos."
    : "No se pudo reproducir el aviso. Comprueba el sonido y pulsa Probar sonido.";
}

async function snapshotWithDeadline<T>(read: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error("La consulta de avisos tardó demasiado. Vuelve a actualizar los avisos.")), 30_000);
  });
  try { return await Promise.race([read, deadline]); }
  finally { clearTimeout(timer); }
}

/** Read-only observer: never creates orders, reviews payments or touches printing. */
export class OrderVoiceController {
  readonly ledger: VoiceLedger;
  private readonly player: OrderVoicePlayer;
  private readonly feeds: Required<Pick<Dependencies, "baseline" | "pending" | "event">>;
  private state = { ...INITIAL_VOICE_STATE };
  private active = true;
  private loading = false;
  private rerun = false;
  private recovering = true;
  private recoveryVersion = 0;
  private queue = new Map<string, VoiceCandidate>();
  private summary = false;
  private draining = false;
  private testing = false;
  private actionVersion = 0;
  private buffered = new Map<string, VoiceCandidate>();

  constructor(private readonly scope: VoiceScope, private readonly publish: (state: VoiceControlState) => void, dependencies: Dependencies = {}) {
    this.ledger = dependencies.ledger ?? new VoiceLedger(scope);
    this.player = dependencies.player ?? new OrderVoicePlayer();
    this.feeds = { baseline: dependencies.baseline ?? loadVoiceBaseline, pending: dependencies.pending ?? loadVoicePending, event: dependencies.event ?? loadVoiceEvent };
  }

  private update(next: Partial<VoiceControlState>) {
    this.state = { ...this.state, ...next };
    if (this.active) this.publish({ ...this.state });
  }

  start() {
    try {
      this.update({ enabled: this.ledger.read().enabled });
      if (this.state.enabled) void this.refresh(true);
    } catch (error) { this.readFailure(error); }
  }

  private readFailure(error: unknown) {
    this.recovering = true;
    this.update({ error: error instanceof Error ? error.message : "No se pudieron actualizar los avisos. Vuelve a intentar.", syncing: false });
  }

  notice(notice: BranchRealtimeNotice) {
    if (!this.active || !this.state.enabled) return;
    if (notice.event === "disconnected") { this.recovering = true; this.recoveryVersion++; if (this.loading) this.rerun = true; return; }
    if (notice.event === "connected") { void this.refresh(true); return; }
    if (this.loading || this.recovering) { this.rerun = true; return; }
    void this.feeds.event(this.scope, notice).then((candidates) => {
      if (!this.active || !this.state.enabled) return;
      if (this.loading || this.recovering) {
        candidates.forEach((candidate) => this.buffered.set(candidate.key, candidate));
        this.rerun = true;
      } else this.enqueue(candidates, false);
    }).catch((error: unknown) => { if (this.active) this.readFailure(error); });
  }

  async refresh(recover = false) {
    if (!this.active || !this.state.enabled) return;
    if (recover) { this.recovering = true; this.recoveryVersion++; }
    if (this.loading) { this.rerun = true; return; }
    this.loading = true;
    const isRecovery = this.recovering;
    const recoveryVersion = this.recoveryVersion;
    this.update({ syncing: isRecovery });
    try {
      const stored = this.ledger.read();
      if (!stored.initialized) {
        const baseline = await snapshotWithDeadline(this.feeds.baseline(this.scope));
        if (!this.active || !this.state.enabled) return;
        await this.ledger.initialize(baseline.mutedOrderIds, baseline.pending.map((item) => item.key));
      } else {
        const excluded = new Set([
          ...stored.mutedOrderIds.map((id) => `order:${id}`),
          ...Object.entries(stored.events).filter(([, event]) => event.state !== "blocked").map(([key]) => key),
        ]);
        const pending = await snapshotWithDeadline(this.feeds.pending(this.scope, excluded));
        if (!this.active || !this.state.enabled) return;
        pending.forEach((candidate) => this.buffered.set(candidate.key, candidate));
      }
      if (!this.active) return;
      if (recoveryVersion !== this.recoveryVersion) {
        this.rerun = true;
        this.update({ syncing: true });
        return;
      }
      this.recovering = false;
      this.update({ syncing: false, error: this.state.blocked ? this.state.error : null });
      const candidates = [...this.buffered.values()];
      this.buffered.clear();
      this.enqueue(candidates, isRecovery);
    } catch (error) { if (this.active) this.readFailure(error); }
    finally {
      this.loading = false;
      if (this.active && this.rerun) {
        this.rerun = false;
        // Coalesce notifications arriving during a read into one further snapshot.
        void this.refresh();
      } else void this.drain();
    }
  }

  private enqueue(candidates: VoiceCandidate[], summary: boolean) {
    if (!this.active || !this.state.enabled) return;
    if (!candidates.length) return;
    for (const candidate of candidates) this.queue.set(candidate.key, candidate);
    this.summary ||= summary;
    void this.drain();
  }

  private async drain() {
    if (this.draining || this.testing || this.state.blocked || !this.active || !this.state.enabled || this.recovering || this.loading) return;
    this.draining = true;
    try {
      while (this.queue.size && this.active && this.state.enabled && !this.state.blocked && !this.recovering) {
        const candidates = [...this.queue.values()].sort((a, b) => a.timestamp.localeCompare(b.timestamp) || a.key.localeCompare(b.key));
        const summarized = this.summary;
        this.summary = false;
        const group = summarized ? candidates : candidates.slice(0, 1);
        group.forEach((candidate) => this.queue.delete(candidate.key));
        const claim = await this.ledger.claim(group.map((candidate) => candidate.key));
        if (!claim) continue;
        let started = false;
        try {
          if (!this.active || !this.state.enabled) { await this.ledger.finish(claim, "unknown"); break; }
          const clip: VoiceClip = summarized ? "summary" : group[0].kind;
          const playback = this.player.play(clip);
          await playback.started;
          started = true;
          await this.ledger.finish(claim, "played");
          await playback.finished;
        } catch (error) {
          if (!started) {
            const definitive = error instanceof DOMException && ["NotAllowedError", "NotSupportedError"].includes(error.name);
            await this.ledger.finish(claim, definitive ? "blocked" : "unknown");
          }
          if (this.active && this.state.enabled) {
            this.update({ blocked: true, error: soundError(error) });
            this.queue.clear();
          }
          break;
        }
      }
    } catch (error) { if (this.active) this.readFailure(error); }
    finally { this.draining = false; }
  }

  async activate() {
    if (!this.active || this.testing || this.draining) return;
    this.testing = true;
    const version = ++this.actionVersion;
    this.update({ busy: true });
    try {
      const playback = this.player.play("order");
      await playback.started;
      if (!this.active || version !== this.actionVersion) return;
      await this.ledger.setEnabled(true);
      if (!this.active || version !== this.actionVersion) return;
      this.update({ enabled: true, blocked: false, error: null });
      await playback.finished;
    } catch (error) { if (this.active && version === this.actionVersion) this.update({ blocked: true, error: soundError(error) }); }
    finally {
      this.testing = false;
      this.update({ busy: false });
      if (this.active && this.state.enabled && !this.state.blocked) void this.refresh(true);
    }
  }

  async test() {
    if (this.testing || this.draining || !this.active) return;
    this.testing = true;
    const version = ++this.actionVersion;
    this.update({ busy: true });
    try {
      const playback = this.player.play("order");
      await playback.started;
      if (!this.active || version !== this.actionVersion) return;
      this.update({ blocked: false, error: null });
      await playback.finished;
    } catch (error) { if (this.active && version === this.actionVersion) this.update({ blocked: true, error: soundError(error) }); }
    finally { this.testing = false; this.update({ busy: false }); if (this.active && this.state.enabled && !this.state.blocked) void this.refresh(true); }
  }

  async silence() {
    this.actionVersion++;
    this.queue.clear();
    this.buffered.clear();
    this.player.stop();
    this.update({ enabled: false, blocked: false, error: null, syncing: false });
    try { await this.ledger.setEnabled(false); }
    catch (error) { this.readFailure(error); }
  }

  storageChanged() {
    if (!this.active) return;
    try {
      const enabled = this.ledger.read().enabled;
      if (enabled !== this.state.enabled) {
        this.update({ enabled });
        if (enabled) void this.refresh(true);
        else { this.queue.clear(); this.buffered.clear(); this.player.stop(); }
      }
    } catch (error) { this.readFailure(error); }
  }

  stop() { this.actionVersion++; this.active = false; this.queue.clear(); this.buffered.clear(); this.player.stop(); }
}
