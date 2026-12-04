import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { WhatsAppConnection } from "./WhatsAppConnection";

const auth = vi.hoisted(() => ({ business: 1, branch: 2 }));
vi.mock("../../lib/api", () => ({ authHeaders: async () => ({
  Authorization: "Bearer test-session", "X-Business-Id": String(auth.business), "X-Branch-Id": String(auth.branch),
}) }));
const qr = "data:image/png;base64,iVBORw0KGgo=";
const state = { configured: true, connected: false, forwarding: false, qr, canDisconnect: true, recovering: false, remoteLogoutUncertain: false };
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); auth.branch = 2; auth.business = 1; });

it("cancels the old scope and ignores even a late successful QR response", async () => {
  let release!: (response: Response) => void;
  const responses = vi.fn<typeof fetch>().mockImplementationOnce(() => new Promise(resolve => { release = resolve; }))
    .mockResolvedValueOnce(Response.json({ ...state, configured: false, canDisconnect: false, qr: null }));
  vi.stubGlobal("fetch", responses);
  const view = render(<WhatsAppConnection key="1:2" businessId={1} branchId={2} branchName="Anterior" />);
  await waitFor(() => expect(responses).toHaveBeenCalledTimes(1));
  const signal = responses.mock.calls[0][1]?.signal;
  auth.branch = 7;
  view.rerender(<WhatsAppConnection key="1:7" businessId={1} branchId={7} branchName="Actual" />);
  expect(await screen.findByText("WhatsApp aún no habilitado.")).toBeVisible();
  expect(signal?.aborted).toBe(true);
  await act(async () => release(Response.json(state)));
  expect(screen.queryByRole("img")).toBeNull();
  expect(screen.queryByRole("button", { name: /Desconectar/ })).toBeNull();
});

it("refuses to fetch a QR when the authenticated local differs from the rendered local", async () => {
  const requests = vi.fn();
  vi.stubGlobal("fetch", requests);
  render(<WhatsAppConnection businessId={1} branchId={7} branchName="Otro" />);
  expect(await screen.findByText("No se pudo consultar el estado de WhatsApp.")).toBeVisible();
  expect(requests).not.toHaveBeenCalled();
});

it("withdraws an unverified QR during a slow poll, then shows only a freshly confirmed image", async () => {
  vi.useFakeTimers();
  let release!: (response: Response) => void;
  const updated = "data:image/png;base64,iVBORw0KGgoA";
  const requests = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json(state))
    .mockImplementationOnce(() => new Promise(resolve => { release = resolve; }))
    .mockResolvedValueOnce(Response.json({ ...state, qr: updated }));
  vi.stubGlobal("fetch", requests);
  await act(async () => { render(<WhatsAppConnection businessId={1} branchId={2} branchName="Principal" />); });
  expect(screen.getByRole("img")).toHaveAttribute("src", qr);
  await act(async () => { await vi.advanceTimersByTimeAsync(2500); });
  expect(requests).toHaveBeenCalledTimes(2);
  await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
  expect(screen.queryByRole("img")).toBeNull();
  await act(async () => release(Response.json(state)));
  expect(screen.queryByRole("img")).toBeNull();
  await act(async () => { await vi.advanceTimersByTimeAsync(2500); });
  expect(screen.getByRole("img")).toHaveAttribute("src", updated);
  expect(requests.mock.calls.every(([, options]) => options?.method === "GET")).toBe(true);
});

it("keeps a QR scannable across consecutive slow but timely network responses", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("fetch", vi.fn(() => new Promise(resolve => {
    window.setTimeout(() => resolve(Response.json(state)), 7000);
  })));
  await act(async () => { render(<WhatsAppConnection businessId={1} branchId={2} branchName="Principal" />); });
  await act(async () => { await vi.advanceTimersByTimeAsync(7000); });
  const image = screen.getByRole("img");
  for (const interval of [9000, 500, 9000, 500]) {
    await act(async () => { await vi.advanceTimersByTimeAsync(interval); });
    expect(screen.getByRole("img")).toBe(image);
  }
});

it("requires a new read on tab restore and on reconnect, ignoring the response from the hidden tab", async () => {
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
  let release!: (response: Response) => void;
  const requests = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json(state))
    .mockImplementationOnce(() => new Promise(resolve => { release = resolve; }))
    .mockResolvedValueOnce(Response.json({ ...state, qr: null, recovering: true }))
    .mockResolvedValueOnce(Response.json({ ...state, qr: "data:image/png;base64,iVBORw0KGgoA" }));
  vi.stubGlobal("fetch", requests);
  render(<WhatsAppConnection businessId={1} branchId={2} branchName="Principal" />);
  expect(await screen.findByRole("img")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Esperar otro QR" }));
  await waitFor(() => expect(requests).toHaveBeenCalledTimes(2));
  expect(screen.queryByRole("img")).toBeNull();
  hidden.mockReturnValue(true);
  fireEvent(document, new Event("visibilitychange"));
  expect(requests.mock.calls[1][1]?.signal?.aborted).toBe(true);
  hidden.mockReturnValue(false);
  fireEvent(document, new Event("visibilitychange"));
  expect(await screen.findByText(/Preparando un nuevo QR/)).toBeVisible();
  await act(async () => release(Response.json(state)));
  expect(screen.queryByRole("img")).toBeNull();
  online.mockReturnValue(false);
  fireEvent(window, new Event("offline"));
  expect(screen.getByText(/Sin conexión a internet/)).toBeVisible();
  expect(requests).toHaveBeenCalledTimes(3);
  online.mockReturnValue(true);
  fireEvent(window, new Event("online"));
  expect(await screen.findByRole("img")).toHaveAttribute("src", "data:image/png;base64,iVBORw0KGgoA");
});
