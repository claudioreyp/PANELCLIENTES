export type VoiceClip = "order" | "evidence" | "summary";
const clips: Record<VoiceClip, string> = {
  order: "/sounds/new-order.wav",
  evidence: "/sounds/new-evidence.wav",
  summary: "/sounds/pending-summary.wav",
};

/** One reusable media element keeps activation and sequential playback together. */
export class OrderVoicePlayer {
  private audio: HTMLAudioElement | null = null;
  private cancel: (() => void) | null = null;

  play(clip: VoiceClip): { started: Promise<void>; finished: Promise<void> } {
    this.stop();
    const audio = this.audio ??= new Audio();
    audio.preload = "auto";
    audio.src = clips[clip];
    let resolveStarted: () => void;
    let rejectStarted: (error: unknown) => void;
    const started = new Promise<void>((resolve, reject) => { resolveStarted = resolve; rejectStarted = reject; });
    void started.catch(() => {});
    let resolveFinished: () => void;
    let rejectFinished: (error: unknown) => void;
    const finished = new Promise<void>((resolve, reject) => { resolveFinished = resolve; rejectFinished = reject; });
    // A failed start can precede the caller awaiting completion.
    void finished.catch(() => {});
    let completed = false;
    const clean = () => {
      clearTimeout(timer);
      audio.removeEventListener("ended", ended);
      audio.removeEventListener("error", failed);
      audio.removeEventListener("playing", playing);
      if (this.cancel === cancel) this.cancel = null;
    };
    const playing = () => { if (!completed) resolveStarted(); };
    const ended = () => { if (completed) return; resolveStarted(); completed = true; clean(); resolveFinished(); };
    const fail = (error: unknown) => {
      if (completed) return;
      completed = true;
      clean();
      audio.pause();
      rejectStarted(error);
      rejectFinished(error);
    };
    const failed = () => fail(new DOMException("No se pudo cargar el aviso de voz.", "NotSupportedError"));
    const cancel = () => fail(new DOMException("Reproducción cancelada", "AbortError"));
    audio.addEventListener("ended", ended, { once: true });
    audio.addEventListener("error", failed, { once: true });
    audio.addEventListener("playing", playing, { once: true });
    this.cancel = cancel;
    const timer = setTimeout(() => fail(new Error("El aviso de voz no terminó de reproducirse.")), 15_000);
    // Keep play() inside the click's synchronous activation when used for testing.
    try { void Promise.resolve(audio.play()).then(playing, fail); }
    catch (error) { fail(error); }
    return { started, finished };
  }

  stop() {
    this.cancel?.();
    this.audio?.pause();
  }
}
