import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../../lib/api";
import { AgentSettings } from "./AgentSettings";
import { SettingsStateProvider } from "./SettingsState";

const mock = vi.hoisted(() => ({ api: vi.fn(), download: vi.fn(), branch: { id: 7 } }));
vi.mock("../../lib/api", async (original) => ({ ...await original<typeof import("../../lib/api")>(), api: mock.api, apiBlob: mock.download, privateImage: vi.fn(async () => new Blob(["image"])) }));
vi.mock("../../lib/tenant", () => ({ useTenant: () => ({ branch: mock.branch }) }));

type Profile = { branch_id: number; version: number; name: string; images: { id: string; url: string }[]; menu_pdf?: { filename: string; size_bytes: number; url: string } | null; yape_qr_url: null; yape_number: string; payment_recipient_name: string };
let profile: Profile;
const savedPdf = { filename: "Carta guardada.pdf", size_bytes: 1500, url: "/never-use-this-public-link.pdf" };
const registration = vi.fn();
const pdf = (name = "Carta nueva.pdf") => new File(["%PDF-1.7\noriginal bytes\n%%EOF"], name, { type: "application/pdf" });
const pdfBlob = () => new Blob(["%PDF-1.7\noriginal bytes\n%%EOF"], { type: "application/pdf" });
const writes = () => mock.api.mock.calls.filter(([, options]) => options?.method);
const card = () => within(screen.getByRole("heading", { name: "Carta en PDF (opcional)" }).closest("section")!);
const choose = (file: File) => fireEvent.change(screen.getByLabelText("Archivo PDF de la carta"), { target: { files: [file] } });
function Workspace({ enabled = true }: { enabled?: boolean }) {
  return <SettingsStateProvider enabled={enabled} onRegistration={registration}><AgentSettings /></SettingsStateProvider>;
}
async function ready() {
  const view = render(<Workspace />);
  await screen.findByDisplayValue("Ana");
  return view;
}
const bytes = (blob: Blob) => new Promise<ArrayBuffer>((resolve) => {
  const reader = new FileReader(); reader.onload = () => resolve(reader.result as ArrayBuffer); reader.readAsArrayBuffer(blob);
});

beforeEach(() => {
  profile = { branch_id: 7, version: 3, name: "Ana", images: [], menu_pdf: null, yape_qr_url: null, yape_number: "999888777", payment_recipient_name: "Titular anterior" };
  mock.branch.id = 7; mock.api.mockReset(); mock.download.mockReset().mockResolvedValue(pdfBlob()); registration.mockClear();
  vi.stubGlobal("URL", class extends URL { static createObjectURL = vi.fn(() => "blob:menu-pdf"); static revokeObjectURL = vi.fn(); });
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  mock.api.mockImplementation(async (_path: string, options?: RequestInit) => {
    if (!options?.method) return profile;
    if (options.method === "POST") {
      const file = (options.body as FormData).get("file") as File;
      profile = { ...profile, menu_pdf: { filename: file.name, size_bytes: file.size, url: "/private-menu-pdf" }, version: profile.version + 1 };
    } else if (options.method === "DELETE") profile = { ...profile, menu_pdf: null, version: profile.version + 1 };
    else profile = { ...profile, ...JSON.parse(options.body as string), version: profile.version + 1 };
    return profile;
  });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers(); });

describe("optional agent menu PDF", () => {
  it("supports older profiles and keeps its slot separate from all ten images", async () => {
    delete profile.menu_pdf;
    profile.images = Array.from({ length: 10 }, (_, index) => ({ id: String(index), url: `/image-${index}` }));
    await ready();
    expect(card().getByText("Aún no hay una carta PDF guardada.")).toBeVisible();
    expect(card().getByRole("button", { name: "Cargar PDF" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Añadir otra imagen" })).toBeDisabled();
    expect(screen.getByRole("heading", { name: "Imágenes del menú" })).toBeVisible();
    expect(mock.download).not.toHaveBeenCalled();
  });

  it("shows loading and prevents file selection until configuration is available", async () => {
    let resolve!: (value: Profile) => void;
    mock.api.mockImplementationOnce(() => new Promise((done) => { resolve = done; }));
    render(<Workspace />);
    expect(card().getByRole("status")).toHaveTextContent("Cargando carta PDF");
    expect(card().getByRole("button", { name: "Cargar PDF" })).toBeDisabled();
    choose(pdf());
    expect(card().queryByRole("button", { name: "Guardar PDF" })).not.toBeInTheDocument();
    await act(async () => resolve(profile));
    expect(card().getByRole("button", { name: "Cargar PDF" })).toBeEnabled();
  });

  it("selects inline without crop or upload and cancels without changing saved assets or drafts", async () => {
    profile.menu_pdf = savedPdf;
    await ready();
    fireEvent.change(screen.getByLabelText("Nombre (opcional)"), { target: { value: "Luna" } });
    choose(pdf());
    expect(card().getByText("Carta guardada.pdf")).toBeVisible();
    expect(card().getByText("Carta nueva.pdf")).toBeVisible();
    expect(screen.queryByRole("slider")).not.toBeInTheDocument();
    expect(writes()).toHaveLength(0);
    expect(registration.mock.calls.at(-1)![0]).toMatchObject({ dirty: true, save: null });
    fireEvent.click(card().getByRole("button", { name: "Cancelar PDF" }));
    expect(card().queryByText("Carta nueva.pdf")).not.toBeInTheDocument();
    expect(card().getByText("Carta guardada.pdf")).toBeVisible();
    expect(screen.getByLabelText("Nombre (opcional)")).toHaveValue("Luna");
    expect(writes()).toHaveLength(0);
  });

  it.each([
    ["wrong type", () => new File(["image"], "menu.pdf", { type: "image/png" })],
    ["empty", () => new File([], "menu.pdf", { type: "application/pdf" })],
    ["oversized", () => new File([new Uint8Array(8 * 1024 * 1024 + 1)], "menu.pdf", { type: "application/pdf" })],
  ])("rejects %s files before saving and keeps the existing PDF", async (_label, file) => {
    profile.menu_pdf = savedPdf;
    await ready(); choose(file());
    expect(card().getByRole("alert")).toHaveTextContent("Elige un archivo PDF de hasta 8 MB");
    expect(card().getByText(savedPdf.filename)).toBeVisible();
    expect(card().queryByRole("button", { name: "Guardar PDF" })).not.toBeInTheDocument();
    expect(screen.getByLabelText("Archivo PDF de la carta")).toHaveValue("");
    expect(writes()).toHaveLength(0);
  });

  it("accepts the exact 8 MiB limit and clears a previous selection when a new file is invalid", async () => {
    await ready();
    choose(new File([new Uint8Array(8 * 1024 * 1024)], "Carta completa.pdf", { type: "application/pdf" }));
    expect(card().getByRole("button", { name: "Guardar PDF" })).toBeEnabled();
    choose(new File(["image"], "otra.png", { type: "image/png" }));
    expect(card().queryByRole("button", { name: "Guardar PDF" })).not.toBeInTheDocument();
    expect(card().queryByText("Carta completa.pdf")).not.toBeInTheDocument();
    expect(writes()).toHaveLength(0);
  });

  it("uploads original bytes, retains name and Yape drafts, and uses the resulting version", async () => {
    profile.menu_pdf = savedPdf;
    await ready();
    fireEvent.change(screen.getByLabelText("Nombre (opcional)"), { target: { value: "Luna" } });
    fireEvent.change(screen.getByLabelText("Nombre del titular"), { target: { value: "Titular nuevo" } });
    const source = pdf(); choose(source);
    fireEvent.click(card().getByRole("button", { name: "Guardar PDF" }));
    await card().findByText("La carta PDF se guardó correctamente.");
    const [path, options] = writes()[0];
    expect(path).toBe("/settings/branches/7/agent/menu-pdf");
    expect(options).toMatchObject({ method: "POST", idempotencyKey: expect.any(String) });
    expect(options.idempotencyKey).not.toBe("");
    expect(options.body.get("expected_version")).toBe("3");
    const uploaded = options.body.get("file") as File;
    expect(uploaded.name).toBe(source.name);
    expect(new Uint8Array(await bytes(uploaded))).toEqual(new Uint8Array(await bytes(source)));
    expect(card().queryByText(savedPdf.filename)).not.toBeInTheDocument();
    expect(card().getByText(source.name)).toBeVisible();
    expect(screen.getByLabelText("Nombre (opcional)")).toHaveValue("Luna");
    expect(screen.getByLabelText("Nombre del titular")).toHaveValue("Titular nuevo");
    fireEvent.click(screen.getByRole("button", { name: "Guardar datos de Yape" }));
    await waitFor(() => expect(writes()).toHaveLength(2));
    expect(JSON.parse(writes()[1][1].body)).toMatchObject({ expected_version: 4, payment_recipient_name: "Titular nuevo" });
  });

  it.each([new Error("Respuesta perdida"), new ApiError("Respuesta perdida", 503)])("blocks double submissions and replays the same file, version and key after %s", async (failure) => {
    profile.menu_pdf = savedPdf;
    await ready(); choose(pdf());
    let reject!: (reason: Error) => void;
    mock.api.mockImplementationOnce(() => new Promise((_resolve, fail) => { reject = fail; }));
    const save = card().getByRole("button", { name: "Guardar PDF" });
    fireEvent.click(save); fireEvent.click(save);
    expect(writes()).toHaveLength(1);
    const original = writes()[0];
    await act(async () => reject(failure));
    expect(card().getByText(savedPdf.filename)).toBeVisible();
    expect(card().getByRole("button", { name: "Cancelar PDF" })).toBeDisabled();
    expect(card().getByRole("alert")).toHaveTextContent("Respuesta perdida");
    fireEvent.click(card().getByRole("button", { name: "Reintentar PDF" }));
    await card().findByText("La carta PDF se guardó correctamente.");
    expect(writes()[1]).toEqual(original);
    expect(writes()[1][1].body).toBe(original[1].body);
  });

  it("allows correction after a definitive rejection and clears old feedback for the next file", async () => {
    await ready(); choose(pdf());
    mock.api.mockRejectedValueOnce(new ApiError("PDF inválido", 422));
    fireEvent.click(card().getByRole("button", { name: "Guardar PDF" }));
    await card().findByText("PDF inválido");
    expect(card().getByRole("button", { name: "Cancelar PDF" })).toBeEnabled();
    const original = writes()[0];
    fireEvent.click(card().getByRole("button", { name: "Cancelar PDF" }));
    choose(pdf("Corregida.pdf"));
    expect(card().queryByRole("alert")).not.toBeInTheDocument();
    fireEvent.click(card().getByRole("button", { name: "Guardar PDF" }));
    await card().findByText("La carta PDF se guardó correctamente.");
    expect(writes()[1][1].idempotencyKey).not.toBe(original[1].idempotencyKey);
  });

  it("reloads a stale profile while retaining the selected file and retries against the refreshed version", async () => {
    profile.menu_pdf = savedPdf;
    await ready(); choose(pdf());
    mock.api.mockImplementationOnce(async () => {
      profile = { ...profile, version: 9, menu_pdf: { ...savedPdf, filename: "Carta de otra sesión.pdf" } };
      throw new ApiError("La carta cambió. Revisa los datos y reintenta.", 409);
    });
    fireEvent.click(card().getByRole("button", { name: "Guardar PDF" }));
    await card().findByText("Carta de otra sesión.pdf");
    expect(card().getByText("Carta nueva.pdf")).toBeVisible();
    fireEvent.click(card().getByRole("button", { name: "Guardar PDF" }));
    await card().findByText("La carta PDF se guardó correctamente.");
    expect(writes()[1][1].body.get("expected_version")).toBe("9");
    expect(writes()[1][1].idempotencyKey).not.toBe(writes()[0][1].idempotencyKey);
  });

  it("confirms deletion, cancels without writing, and retries the identical uncertain DELETE", async () => {
    profile.menu_pdf = savedPdf;
    await ready();
    fireEvent.click(card().getByRole("button", { name: "Eliminar PDF" }));
    let dialog = within(screen.getByRole("alertdialog", { name: "Eliminar carta PDF" }));
    fireEvent.click(dialog.getByRole("button", { name: "Seguir editando" }));
    expect(writes()).toHaveLength(0);
    fireEvent.click(card().getByRole("button", { name: "Eliminar PDF" }));
    dialog = within(screen.getByRole("alertdialog", { name: "Eliminar carta PDF" }));
    mock.api.mockRejectedValueOnce(new Error("offline"));
    fireEvent.click(dialog.getByRole("button", { name: "Eliminar PDF" }));
    await card().findByText("offline");
    const original = writes()[0];
    expect(original[0]).toBe("/settings/branches/7/agent/menu-pdf?expected_version=3");
    expect(original[1]).toMatchObject({ method: "DELETE" });
    expect(original[1].body).toBeUndefined();
    expect(card().getByText(savedPdf.filename)).toBeVisible();
    fireEvent.click(dialog.getByRole("button", { name: "Reintentar" }));
    await card().findByText("La carta PDF se eliminó correctamente.");
    expect(writes()[1]).toEqual(original);
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(card().queryByRole("button", { name: "Descargar PDF" })).not.toBeInTheDocument();
  });

  it("ignores a late upload after branch change and never moves the file draft to the new branch", async () => {
    const view = await ready(); choose(pdf());
    let resolve!: (value: Profile) => void;
    mock.api.mockImplementationOnce(() => new Promise((done) => { resolve = done; }));
    fireEvent.click(card().getByRole("button", { name: "Guardar PDF" }));
    mock.branch.id = 8; view.rerender(<Workspace />);
    await screen.findByDisplayValue("Ana");
    await act(async () => resolve({ ...profile, version: 4, menu_pdf: savedPdf }));
    expect(card().queryByText(savedPdf.filename)).not.toBeInTheDocument();
    expect(card().queryByText("Carta nueva.pdf")).not.toBeInTheDocument();
    expect(card().queryByText("La carta PDF se guardó correctamente.")).not.toBeInTheDocument();
    expect(card().getByRole("button", { name: "Cargar PDF" })).toBeEnabled();
  });

  it("ignores a disabled upload response and permits only an exact retry when the scope is restored", async () => {
    const view = await ready(); choose(pdf());
    let resolve!: (value: Profile) => void;
    mock.api.mockImplementationOnce(() => new Promise((done) => { resolve = done; }));
    fireEvent.click(card().getByRole("button", { name: "Guardar PDF" }));
    const original = writes()[0];
    view.rerender(<Workspace enabled={false} />);
    await act(async () => resolve({ ...profile, version: 4, menu_pdf: savedPdf }));
    expect(card().queryByText("La carta PDF se guardó correctamente.")).not.toBeInTheDocument();
    view.rerender(<Workspace />);
    await waitFor(() => expect(card().getByRole("button", { name: "Reintentar PDF" })).toBeEnabled());
    fireEvent.click(card().getByRole("button", { name: "Reintentar PDF" }));
    await card().findByText("La carta PDF se guardó correctamente.");
    expect(writes()[1]).toEqual(original);
  });

  it("does not replace a newer confirmed profile with an older idempotent replay", async () => {
    const view = await ready(); choose(pdf());
    let resolve!: (value: Profile) => void;
    mock.api.mockImplementationOnce(() => new Promise((done) => { resolve = done; }));
    fireEvent.click(card().getByRole("button", { name: "Guardar PDF" }));
    view.rerender(<Workspace enabled={false} />);
    await act(async () => resolve({ ...profile, version: 4, menu_pdf: savedPdf }));
    profile = { ...profile, version: 6, menu_pdf: { ...savedPdf, filename: "Carta más reciente.pdf" } };
    view.rerender(<Workspace />);
    await card().findByText("Carta más reciente.pdf");
    mock.api.mockResolvedValueOnce({ ...profile, version: 4, menu_pdf: savedPdf });
    fireEvent.click(card().getByRole("button", { name: "Reintentar PDF" }));
    await card().findByText("La carta PDF se guardó correctamente.");
    expect(card().getByText("Carta más reciente.pdf")).toBeVisible();
    expect(card().queryByText(savedPdf.filename)).not.toBeInTheDocument();
  });
});

describe("authenticated menu PDF download", () => {
  beforeEach(() => { profile.menu_pdf = savedPdf; });

  it("downloads on click through the scoped endpoint and revokes its object URL", async () => {
    await ready();
    expect(mock.download).not.toHaveBeenCalled();
    vi.useFakeTimers();
    await act(async () => { fireEvent.click(card().getByRole("button", { name: "Descargar PDF" })); });
    expect(mock.download).toHaveBeenCalledExactlyOnceWith("/settings/branches/7/agent/menu-pdf?v=3");
    expect(HTMLAnchorElement.prototype.click).toHaveBeenCalledTimes(1);
    const anchor = vi.mocked(HTMLAnchorElement.prototype.click).mock.contexts[0] as HTMLAnchorElement;
    expect(anchor.download).toBe(savedPdf.filename);
    expect(anchor.href).toBe("blob:menu-pdf");
    act(() => { vi.advanceTimersByTime(60_000); });
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:menu-pdf");
  });

  it.each(["branch", "disable", "version"] as const)("blocks duplicate clicks and ignores a late download after %s changes", async (change) => {
    const view = await ready();
    let resolve!: (value: Blob) => void;
    mock.download.mockImplementationOnce(() => new Promise((done) => { resolve = done; }));
    const download = card().getByRole("button", { name: "Descargar PDF" });
    fireEvent.click(download); fireEvent.click(download);
    expect(mock.download).toHaveBeenCalledTimes(1);
    if (change === "branch") { mock.branch.id = 8; view.rerender(<Workspace />); }
    else if (change === "disable") view.rerender(<Workspace enabled={false} />);
    else {
      fireEvent.change(screen.getByLabelText("Nombre (opcional)"), { target: { value: "Luna" } });
      fireEvent.click(screen.getByRole("button", { name: "Guardar" }));
      await screen.findByText("Los cambios se guardaron correctamente.");
    }
    await act(async () => resolve(pdfBlob()));
    expect(HTMLAnchorElement.prototype.click).not.toHaveBeenCalled();
    expect(URL.createObjectURL).not.toHaveBeenCalled();
  });

  it.each(["empty", "json", "unauthorized"] as const)("keeps %s download failures recoverable without downloading unexpected data", async (failure) => {
    await ready();
    if (failure === "empty") mock.download.mockResolvedValueOnce(new Blob([], { type: "application/pdf" }));
    else if (failure === "json") mock.download.mockResolvedValueOnce(new Blob(["private error"], { type: "application/json" }));
    else mock.download.mockRejectedValueOnce(new ApiError("private error", 403));
    fireEvent.click(card().getByRole("button", { name: "Descargar PDF" }));
    expect(await card().findByRole("alert")).toHaveTextContent("No se pudo descargar el PDF");
    expect(card().queryByText("private error")).not.toBeInTheDocument();
    expect(HTMLAnchorElement.prototype.click).not.toHaveBeenCalled();
    expect(URL.createObjectURL).not.toHaveBeenCalled();
    fireEvent.click(card().getByRole("button", { name: "Descargar PDF" }));
    await waitFor(() => expect(HTMLAnchorElement.prototype.click).toHaveBeenCalledTimes(1));
    expect(card().queryByRole("alert")).not.toBeInTheDocument();
  });
});
