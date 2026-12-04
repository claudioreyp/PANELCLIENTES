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

const updated = "data:image/png;base64,iVBORw0KGgoA";
async function advance(ms: number) { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); }

it("offers the current attested QR on opening, keeps it during healthy checks and replaces it on rotation", async () => {
  vi.useFakeTimers();
  let current = qr;
  const fetchState = vi.fn(async () => Response.json({ ...state, qr: current, qrRemainingMs: 24_000 }));
  vi.stubGlobal("fetch", fetchState);
  await act(async () => { render(<WhatsAppConnection businessId={1} branchId={2} branchName="Principal" />); });
  const image = screen.getByRole("img");
  expect(image).toHaveAttribute("src", qr);
  await advance(2500);
  expect(screen.getByRole("img")).toBe(image);
  current = updated;
  await advance(2500);
  expect(screen.getByRole("img")).toHaveAttribute("src", updated);
  expect(fetchState).toHaveBeenCalledTimes(3);
});

it("hides an expired QR even while the next read is still in flight", async () => {
  vi.useFakeTimers();
  const fetchState = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ ...state, qrRemainingMs: 6500 }))
    .mockImplementationOnce(() => new Promise(() => {}));
  vi.stubGlobal("fetch", fetchState);
  await act(async () => { render(<WhatsAppConnection businessId={1} branchId={2} branchName="Principal" />); });
  expect(screen.getByRole("img")).toBeVisible();
  await advance(3500);
  expect(fetchState).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole("img")).toBeNull();
});

it("withholds the first QR, qualifies a rotation, and removes the same image at its fixed deadline", async () => {
  vi.useFakeTimers();
  let current = qr;
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ ...state, qr: current })));
  await act(async () => { render(<WhatsAppConnection businessId={1} branchId={2} branchName="Principal" />); });
  expect(screen.queryByRole("img")).toBeNull();
  current = updated;
  await advance(1500);
  expect(screen.getByText(/Comprobando/)).toBeVisible();
  await advance(10_499);
  expect(screen.queryByRole("img")).toBeNull();
  await advance(1);
  expect(screen.getByRole("img")).toHaveAttribute("src", updated);
  await advance(25_000);
  expect(screen.queryByRole("img")).toBeNull();
  await advance(10_000);
  expect(screen.queryByRole("img")).toBeNull();
});

it("shows the connected state immediately even while a replacement image is being checked", async () => {
  vi.useFakeTimers();
  let result = state;
  vi.stubGlobal("fetch", vi.fn(async () => Response.json(result)));
  await act(async () => { render(<WhatsAppConnection businessId={1} branchId={2} branchName="Principal" />); });
  result = { ...state, qr: updated };
  await advance(2500);
  expect(screen.getByText(/Comprobando/)).toBeVisible();
  result = { ...state, connected: true, forwarding: true };
  await advance(2500);
  expect(screen.getByText("WhatsApp conectado. Agente activo.")).toBeVisible();
  expect(screen.queryByRole("img")).toBeNull();
});

it("requires a new observation on tab restore and on reconnect, ignoring the hidden tab's response", async () => {
  vi.useFakeTimers();
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
  let release!: (response: Response) => void;
  const requests = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ ...state, qr: null }))
    .mockResolvedValueOnce(Response.json(state))
    .mockImplementationOnce(() => new Promise(resolve => { release = resolve; }))
    .mockResolvedValueOnce(Response.json({ ...state, qr: null, recovering: true }))
    .mockImplementation(async () => Response.json({ ...state, qr: updated }));
  vi.stubGlobal("fetch", requests);
  await act(async () => { render(<WhatsAppConnection businessId={1} branchId={2} branchName="Principal" />); });
  await advance(5000);
  hidden.mockReturnValue(true);
  fireEvent(document, new Event("visibilitychange"));
  expect(requests.mock.calls[2][1]?.signal?.aborted).toBe(true);
  hidden.mockReturnValue(false);
  await act(async () => { fireEvent(document, new Event("visibilitychange")); });
  expect(screen.getByText(/Preparando un nuevo QR/)).toBeVisible();
  await act(async () => release(Response.json(state)));
  expect(screen.queryByRole("img")).toBeNull();
  online.mockReturnValue(false);
  fireEvent(window, new Event("offline"));
  expect(screen.getByText(/Sin conexión a internet/)).toBeVisible();
  online.mockReturnValue(true);
  await act(async () => { fireEvent(window, new Event("online")); });
  await advance(20_000);
  expect(screen.queryByRole("img")).toBeNull();
  expect(screen.getByText("Esperando un nuevo QR del local…")).toBeVisible();
});
