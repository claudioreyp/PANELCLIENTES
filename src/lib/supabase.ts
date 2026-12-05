import { createClient } from "@supabase/supabase-js";

const url = import.meta.env.VITE_SUPABASE_URL;
const publishableKey = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY || import.meta.env.VITE_SUPABASE_ANON_KEY;

export function sessionFetch(base: string): typeof fetch {
  const tokenEndpoint = base.replace(/\/$/, "") + "/auth/v1/token";
  let retryAfter = 0;
  return async (input, init) => {
    const endpoint = new URL(input instanceof Request ? input.url : String(input));
    const refresh = endpoint.origin + endpoint.pathname === tokenEndpoint
      && endpoint.searchParams.get("grant_type") === "refresh_token";
    if (refresh && Date.now() < retryAfter) return new Response(null, { status: 503 });
    const response = await fetch(input, init);
    if (!refresh || response.status !== 429) return response;

    // Auth v2 treats 429 as a permanent refresh failure and removes an expired session.
    // Preserve the credential and respect the provider's backoff during SDK retries.
    const header = response.headers.get("Retry-After");
    const delay = header && /^\d+$/.test(header) ? Number(header) * 1000 : Date.parse(header || "") - Date.now();
    retryAfter = Date.now() + (Number.isFinite(delay) && delay > 0 ? delay : 30_000);
    return new Response(null, { status: 503 });
  };
}

export const supabase = url && publishableKey
  ? createClient(url, publishableKey, {
      auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
      global: { fetch: sessionFetch(url) },
    })
  : null;

export function createRecoverySupabase() {
  return url && publishableKey
    ? createClient(url, publishableKey, {
        auth: {
          storageKey: `escalar-pos-recovery-${crypto.randomUUID()}`,
          persistSession: false,
          autoRefreshToken: false,
          detectSessionInUrl: false,
          flowType: "implicit",
        },
      })
    : null;
}
