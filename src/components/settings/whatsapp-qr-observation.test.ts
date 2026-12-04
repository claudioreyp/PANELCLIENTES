import { expect, it } from "vitest";
import { createQrObservation } from "./whatsapp-qr-observation";

function fixture() {
  const observation = createQrObservation();
  return (image: string | null, startedSeconds: number, receivedSeconds = startedSeconds) =>
    observation.observe(image, startedSeconds * 1000, receivedSeconds * 1000);
}

it("suppresses A invalidated at 10 s, qualifies B after its first 15 s, and never renews B's deadline", () => {
  const read = fixture();
  expect(read("A", 0).phase).toBe("waiting");
  expect(read("A", 5).phase).toBe("waiting");
  expect(read(null, 10).phase).toBe("waiting");
  expect(read("B", 13).phase).toBe("checking");
  for (const t of [18, 23, 27]) expect(read("B", t).phase).toBe("checking");
  for (const t of [28, 33, 38, 43]) expect(read("B", t)).toEqual({ phase: "ready", hideAt: 47_000 });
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

it("a delayed second response cannot prove that a code existed for 15 seconds", () => {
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
