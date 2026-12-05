import { afterEach, expect, it, vi } from "vitest";
import { sessionFetch } from "./supabase";

const base = "https://auth.example.test";
const endpoint = base + "/auth/v1/token";
const refresh = endpoint + "?grant_type=refresh_token";

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

it("keeps a throttled refresh retryable and waits for Retry-After before sending again", async () => {
  vi.useFakeTimers();
  const transport = vi.fn()
    .mockResolvedValueOnce(new Response(null, { status: 429, headers: { "Retry-After": "60" } }))
    .mockResolvedValueOnce(new Response(null, { status: 200 }));
  vi.stubGlobal("fetch", transport);
  const request = sessionFetch(base);
  expect((await request(refresh)).status).toBe(503);
  vi.advanceTimersByTime(59999);
  expect((await request(refresh)).status).toBe(503);
  expect(transport).toHaveBeenCalledOnce();
  vi.advanceTimersByTime(1);
  expect((await request(refresh)).status).toBe(200);
});

it.each([
  [endpoint + "?grant_type=password", 429],
  [refresh, 400],
  [refresh, 401],
  [refresh, 403],
  ["https://other.example.test/auth/v1/token?grant_type=refresh_token", 429],
] as const)("passes the original result through for %s (%i)", async (url, status) => {
  const response = new Response(null, { status });
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response));
  expect(await sessionFetch(base)(url)).toBe(response);
});
