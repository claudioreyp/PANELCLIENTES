import { expect, it } from "vitest";
import { createQrObservation } from "./whatsapp-qr-observation";

function fixture() {
  const observation = createQrObservation();
  return (image: string | null, startedSeconds: number, receivedSeconds = startedSeconds) =>
    observation.observe(image, startedSeconds * 1000, receivedSeconds * 1000);
}

it("suppresses a ten-second transient, qualifies B at 10.5 s, and never renews its deadline", () => {
  const read = fixture();
  read(null, -1);
  expect(read("A", 0).phase).toBe("checking");
  expect(read("A", 5).phase).toBe("checking");
  expect(read(null, 10).phase).toBe("waiting");
  expect(read("B", 13).phase).toBe("checking");
  for (const t of [18, 23, 23.49]) expect(read("B", t).phase).toBe("checking");
  for (const t of [23.5, 28, 33, 38, 43]) expect(read("B", t)).toEqual({ phase: "ready", hideAt: 47_000 });
  for (const t of [47, 50, 53]) expect(read("B", t).phase).toBe("waiting");
});

it("uses the preceding request start to bound expiry, even when its response was delayed", () => {
  const read = fixture();
  read("A", 0, 9.8);
  read("B", 12.5, 12.6);
  read("B", 20);
  expect(read("B", 28)).toEqual({ phase: "ready", hideAt: 37_000 });
  expect(read("B", 37).phase).toBe("waiting");
});

it("a delayed second response cannot prove that a code existed for 10.5 seconds", () => {
  const read = fixture();
  read(null, -2);
  read("A", 0, 0.1);
  read("A", 4, 5);
  expect(read("A", 8, 17.4).phase).not.toBe("ready");
  expect(read(null, 20).phase).toBe("waiting");
});

it("does not revive images across a gap or a transient disappearance, then recovers on a new rotation", () => {
  const read = fixture();
  read(null, 0);
  read("A", 2);
  read("A", 12);
  expect(read("A", 18).phase).toBe("ready");
  expect(read("A", 35).phase).toBe("waiting");
  read(null, 37);
  expect(read("A", 40).phase).toBe("waiting");
  expect(read("B", 42).phase).toBe("checking");
  read("B", 48);
  expect(read("B", 58).phase).toBe("ready");
});

it("uses an attested lifetime on the first read and does not extend the deadline on later reads", () => {
  const qr = createQrObservation();
  expect(qr.observe("A", 1000, 1800, 22_000)).toEqual({ phase: "ready", hideAt: 20_000 });
  expect(qr.observe("A", 5000, 5800, 22_000)).toEqual({ phase: "ready", hideAt: 20_000 });
  expect(qr.observe("A", 18_000, 20_000, 9000).phase).toBe("waiting");
  expect(qr.observe("A", 20_100, 20_500, 35_000).phase).toBe("waiting");
  expect(qr.observe("B", 21_000, 21_500, 16_000)).toEqual({ phase: "ready", hideAt: 34_000 });
});

it("counts a new code's age at the source while suppressing socket codes that vanish at ten seconds", () => {
  const qr = createQrObservation();
  expect(qr.observe("A", 0, 500, 39_000)).toEqual({ phase: "checking", checkAt: 10_000 });
  expect(qr.observe("A", 8000, 8500, 31_000).phase).toBe("checking");
  expect(qr.observe(null, 9000, 9500).phase).toBe("waiting");
  expect(qr.observe("A", 10_000, 10_500, 29_000).phase).toBe("waiting");
  expect(qr.observe("B", 11_000, 11_500, 39_000).phase).toBe("checking");
  expect(qr.observe("B", 20_800, 21_000, 29_500).phase).toBe("ready");
});

it("rejects untrusted lifetimes and a QR that ran out of scan time in transit", () => {
  for (const ms of [-1, 40_001, Infinity, NaN, 0, 9500]) {
    expect(createQrObservation().observe("A", 1000, 8000, ms).phase).toBe("waiting");
  }
});

it("does not reoffer a skipped or withdrawn QR when focus or connectivity returns", () => {
  const qr = createQrObservation();
  qr.observe("A", 0, 100, 30_000);
  qr.skip();
  qr.reset();
  expect(qr.observe("A", 1000, 1100, 28_000).phase).toBe("waiting");
  expect(qr.observe("B", 2200, 2300, 29_000).phase).toBe("ready");
  qr.observe(null, 3300, 3400);
  expect(qr.observe("B", 4400, 4500, 27_000).phase).toBe("waiting");
});
