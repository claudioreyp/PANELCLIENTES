const gatewayLifetimeMs = 40_000;
// A gateway code was observed to disappear after only ten seconds.
const stabilityMs = 10_500;
const scanMarginMs = 3000;
export const qrContinuityMs = 15_000;

export type QrPhase = "waiting" | "checking" | "ready";

export function createQrObservation() {
  let previousRead: { started: number; received: number } | null = null;
  let lastImage: string | null = null;
  let discardedImage: string | null = null;
  let candidate: { checkAt: number; hideAt: number | null } | null = null;

  function reset() { previousRead = null; lastImage = null; candidate = null; }
  function skip() {
    if (lastImage !== null) discardedImage = lastImage;
    candidate = null;
  }

  function observe(qr: string | null, started: number, received: number, remainingMs?: number | null): { phase: QrPhase; hideAt?: number; checkAt?: number } {
    if (received - started >= qrContinuityMs || (previousRead && received - previousRead.received >= qrContinuityMs)) reset();
    const previousStart = previousRead?.started;
    previousRead = { started, received };
    if (!qr) {
      skip();
      return { phase: "waiting" };
    }
    if (qr !== lastImage) {
      lastImage = qr;
      // The rotation happened after the preceding, different snapshot was requested.
      // Without that observation the first image could already be expiring.
      candidate = {
        checkAt: received + stabilityMs, hideAt: previousStart === undefined ? null : previousStart + gatewayLifetimeMs - scanMarginMs,
      };
    }
    if (!candidate || qr === discardedImage) return { phase: "waiting" };
    let matureAtSource = false;
    if (remainingMs != null) {
      if (!Number.isFinite(remainingMs) || remainingMs < 0 || remainingMs > gatewayLifetimeMs) return { phase: "waiting" };
      // The relay measured the remaining lifetime after this request began.
      // Anchoring at request start discounts response latency and clock skew.
      const deadline = started + remainingMs - scanMarginMs;
      candidate.hideAt = Math.min(candidate.hideAt ?? deadline, deadline);
      const age = gatewayLifetimeMs - remainingMs;
      matureAtSource = age >= stabilityMs;
      candidate.checkAt = Math.min(candidate.checkAt, received + Math.max(0, stabilityMs - age));
    }
    if (candidate.hideAt === null) return { phase: "waiting" };
    if (received >= candidate.hideAt) {
      skip();
      return { phase: "waiting" };
    }
    // Responses can arrive late. The two samples are certainly at least this far apart.
    if (!matureAtSource && started < candidate.checkAt) return { phase: "checking", checkAt: candidate.checkAt };
    return { phase: "ready", hideAt: candidate.hideAt };
  }
  return { observe, reset, skip };
}
