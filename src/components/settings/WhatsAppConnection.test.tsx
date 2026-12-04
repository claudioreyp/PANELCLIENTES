import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { WhatsAppConnection } from "./WhatsAppConnection";

const auth = vi.hoisted(() => ({ business: 1, branch: 2 }));
vi.mock("../../lib/api", () => ({ authHeaders: async () => ({
  Authorization: "Bearer test-session", "X-Business-Id": String(auth.business), "X-Branch-Id": String(auth.branch),
}) }));
const qr = "data:image/png;base64,iVBORw0KGgo=";
const state = { configured: true, connected: false, forwarding: false, qr, canDisconnect: true, recovering: false, remoteLogoutUncertain: false };
afterEach(() => { cleanup(); vi.unstubAllGlobals(); auth.branch = 2; auth.business = 1; });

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
