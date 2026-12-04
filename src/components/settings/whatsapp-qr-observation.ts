const gatewayLifetimeMs = 40_000;
const stabilityMs = 15_000;
const scanMarginMs = 3000;
export const qrContinuityMs = 15_000;

export type QrPhase = "waiting" | "checking" | "ready";

export function createQrObservation() {
  let previousRead: { started: number; received: number } | null = null;
  let lastImage: string | null = null;
  let candidate: { firstReceived: number; hideAt: number } | null = null;

  function reset() { previousRead = null; lastImage = null; candidate = null; }

  function observe(qr: string | null, started: number, received: number): { phase: QrPhase; hideAt?: number } {
    if (received - started >= qrContinuityMs || (previousRead && received - previousRead.received >= qrContinuityMs)) reset();
    const previousStart = previousRead?.started;
    previousRead = { started, received };
    if (!qr) {
      candidate = null;
      return { phase: "waiting" };
    }
    if (qr !== lastImage) {
      lastImage = qr;
      // The rotation happened after the preceding, different snapshot was requested.
      // Without that observation the first image could already be expiring.
      candidate = previousStart === undefined ? null : {
        firstReceived: received, hideAt: previousStart + gatewayLifetimeMs - scanMarginMs,
      };
    }
    if (!candidate || received >= candidate.hideAt) return { phase: "waiting" };
    // Responses can arrive late. The two samples are certainly at least this far apart.
    if (started - candidate.firstReceived < stabilityMs) return { phase: "checking" };
    return { phase: "ready", hideAt: candidate.hideAt };
  }
  return { observe, reset, skip: () => { candidate = null; } };
}
