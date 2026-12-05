import { afterEach, describe, expect, it, vi } from "vitest";
import { api, publicApi } from "./api";

describe("public menu assets during the API domain migration", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it.each(["https://api.escalarai.com", "https://api.escalarai.tech"])("uses the configured production origin %s for stored Escalar photos", async origin => {
    vi.stubEnv("VITE_API_BASE_URL", origin + "/api/v1");
    vi.resetModules();
    const { publicAssetUrl } = await import("./api");
    const photo = "/api/v1/public/catalog/products/27/image?v=2#preview";
    expect(publicAssetUrl(photo)).toBe(origin + photo);
    expect(publicAssetUrl("https://api.escalarai.tech" + photo)).toBe(origin + photo);
    for (const other of ["https://cdn.example/photo.png", "https://api.escalarai.tech.example/photo.png", "data:image/png;base64,AAAA", "blob:https://example.com/id"]) {
      expect(publicAssetUrl(other)).toBe(other);
    }
  });
});

describe("API transport errors", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("retries safe reads before replacing Failed to fetch with an actionable error", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn().mockRejectedValue(new TypeError("Failed to fetch"));
    vi.stubGlobal("fetch", fetchMock);

    const request = publicApi("/health");
    const assertion = expect(request).rejects.toMatchObject({
      status: 0,
      code: "NETWORK_UNREACHABLE",
      message: "No pudimos conectar con el servidor del POS. Espera unos segundos e inténtalo nuevamente.",
      details: {
        kind: "transport",
        method: "GET",
        path: "/api/v1/health",
        attempts: 5,
      },
    });
    await vi.runAllTimersAsync();
    await assertion;
    expect(fetchMock).toHaveBeenCalledTimes(5);
  });

  it("recovers a safe read after a brief API restart", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn()
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce(new Response(
        JSON.stringify({ status: "ok" }),
        { status: 200, headers: { "content-type": "application/json" } },
      ));
    vi.stubGlobal("fetch", fetchMock);

    const request = publicApi<{ status: string }>("/health");
    await vi.runAllTimersAsync();

    await expect(request).resolves.toEqual({ status: "ok" });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("does not retry writes after a transport error", async () => {
    const fetchMock = vi.fn().mockRejectedValue(new TypeError("Failed to fetch"));
    vi.stubGlobal("fetch", fetchMock);

    await expect(publicApi("/catalog/promotions", {
      method: "POST",
      body: JSON.stringify({ name: "Promoción" }),
    })).rejects.toMatchObject({ status: 0 });
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("discovers member scope without a stale branch while keeping operational requests scoped", async () => {
    const fetchMock = vi.fn().mockImplementation(() => Promise.resolve(new Response("{}")));
    vi.stubGlobal("fetch", fetchMock);
    localStorage.setItem("impulsa.authMode", "device");
    sessionStorage.setItem("impulsa.businessId", "10");
    sessionStorage.setItem("impulsa.branchId", "91");
    localStorage.setItem("impulsa.branchId", "92"); // Another tab's legacy scope.
    try {
      for (const path of ["/context", "/me", "/tables?branch_id=91"]) await api(path);
      await api("/context/preferred-branch/93", { method: "PUT" });
      const headers = fetchMock.mock.calls.map(([, init]) => new Headers(init.headers));
      expect(headers.map(value => value.get("X-Branch-Id"))).toEqual([null, null, "91", null]);
      expect(headers.every(value => value.get("X-Business-Id") === "10")).toBe(true);
    } finally {
      localStorage.clear(); sessionStorage.clear();
    }
  });

  it("identifies a generic router 404 as an unsupported API contract", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(
      JSON.stringify({ detail: "Not Found" }),
      { status: 404, headers: { "content-type": "application/json" } },
    )));

    await expect(publicApi("/catalog/products/9/availability")).rejects.toMatchObject({
      status: 404,
      code: "API_CONTRACT_UNSUPPORTED",
      message: "La API del POS todavía no incluye esta operación. Actualiza el servicio de la API antes de intentarlo otra vez.",
    });
  });

  it("uses catalog error codes instead of exposing backend wording", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(
      JSON.stringify({
        detail: {
          code: "CATEGORY_LAST_VISIBLE_PRODUCTS",
          message: "internal catalog guard",
        },
      }),
      { status: 409, headers: { "content-type": "application/json" } },
    )));

    await expect(publicApi("/catalog/categories/3")).rejects.toMatchObject({
      status: 409,
      code: "CATEGORY_LAST_VISIBLE_PRODUCTS",
      message: "No puedes borrar esta categoría porque contiene los últimos productos visibles del restaurante.",
    });
  });

  it.each([
    ["BRANCH_CLOSED", "Este pedido está fuera del horario de atención de la sucursal."],
    ["PRODUCT_SCHEDULE_CLOSED", "Uno o más productos del pedido están fuera de su horario de venta."],
  ])("shows the reason for a %s rejection in Spanish", async (code, message) => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(
      JSON.stringify({ code, detail: "Schedule constraint" }),
      { status: 409, headers: { "content-type": "application/json" } },
    )));

    localStorage.setItem("impulsa.authMode", "device");
    try {
      await expect(api("/orders", { method: "POST" })).rejects.toMatchObject({ status: 409, code, message });
    } finally {
      localStorage.removeItem("impulsa.authMode");
    }
  });
});
