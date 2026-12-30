/**
 * SignFirst ER - serverless function for Sign-Speak IRIS 5 realtime sessions.
 *
 * Target runtime: Cloudflare Workers (module syntax). A Vercel Edge Function port
 * keeps the same handlers; only the KV binding calls change (see README.md).
 *
 * Why this function exists:
 *   1. The Sign-Speak secret key must never reach the browser. The browser asks this
 *      function for a short-lived client secret (s8k_cs_...), which is minted with
 *      POST https://api.sign-speak.com/v1/realtime/client_secrets.
 *   2. The public demo link is protected by a passcode so random visitors cannot
 *      spend the $100 hackathon credit.
 *   3. A monthly minute budget (KV counter) keeps the judged live link alive
 *      through the judging window (Jan 1-5, 2027). When the cap is reached the
 *      function answers 429 and the client falls back to its simulated mode.
 *
 * Bindings and variables (wrangler.toml):
 *   KV namespace binding : BUDGET      (stores usage and rate-limit counters)
 *   Secret               : SIGNSPEAK_API_KEY   (sk_live_..., never exposed)
 *   Secret               : DEMO_PASSCODE       (shared with judges only)
 *   Var                  : MAX_MINUTES         (default "150")
 *   Var                  : RATE_LIMIT          (default "6" mints per 10 minutes per IP)
 *   Var                  : MIN_INTERVAL_SEC    (default "4")
 *   Var                  : JUDGING_START       (default "2026-12-31T15:00:00Z" = Jan 1 00:00 KST)
 *   Var                  : DEMO_OPEN           ("true" only during your own build/testing)
 *   Var                  : ALLOWED_ORIGIN      (e.g. "https://signfirst-er.pages.dev")
 *
 * NOTE (2026-12-24): the exact JSON body of POST /realtime/client_secrets was not
 * exercised yet. The fields below follow docs.sign-speak.com/guides/realtime and
 * must be confirmed with one real 30-second session on 2026-12-25.
 */

const UPSTREAM = "https://api.sign-speak.com/v1";

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const cors = corsHeaders(request.headers.get("Origin") || "", env);

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: cors });
    }

    try {
      if (url.pathname === "/api/client-secret" && request.method === "POST") {
        return await handleClientSecret(request, env, cors);
      }
      if (url.pathname === "/api/session-report" && request.method === "POST") {
        return await handleSessionReport(request, env, cors);
      }
      if (url.pathname === "/api/usage" && request.method === "GET") {
        return await handleUsage(request, env, cors);
      }
      return json({ error: "not_found" }, 404, cors);
    } catch (err) {
      return json({ error: "server_error", message: String((err && err.message) || err) }, 500, cors);
    }
  },
};

// ---------------------------------------------------------------------------
// Handlers
// ---------------------------------------------------------------------------

async function handleClientSecret(request, env, cors) {
  if (!authorize(request, env)) {
    return json({ error: "bad_passcode" }, 401, cors);
  }

  const now = new Date();

  if (env.JUDGING_START && now < new Date(env.JUDGING_START) && env.DEMO_OPEN !== "true") {
    return json({ error: "demo_closed", message: "The public demo opens on January 1, 2027 (KST)." }, 403, cors);
  }

  const maxMinutes = Number(env.MAX_MINUTES || 150);
  const used = await readUsedMinutes(env, now);
  if (used >= maxMinutes) {
    return json({ error: "quota_exhausted", used_minutes: used, max_minutes: maxMinutes }, 429, cors);
  }

  const ip = request.headers.get("CF-Connecting-IP") || "unknown";
  const bucket = Math.floor(now.getTime() / (10 * 60 * 1000));
  const rateKey = "rl:" + ip + ":" + bucket;
  const count = Number((await env.BUDGET.get(rateKey)) || "0");
  const rateLimit = Number(env.RATE_LIMIT || 6);
  if (count >= rateLimit) {
    return json({ error: "rate_limited", retry_after_seconds: 600 - Math.floor((now.getTime() / 1000) % 600) }, 429, cors);
  }

  const lastKey = "last:" + ip;
  const last = Number((await env.BUDGET.get(lastKey)) || "0");
  const minIntervalMs = Number(env.MIN_INTERVAL_SEC || 4) * 1000;
  if (now.getTime() - last < minIntervalMs) {
    return json({ error: "too_soon", message: "Please wait a few seconds before opening another session." }, 429, cors);
  }

  await env.BUDGET.put(rateKey, String(count + 1), { expirationTtl: 900 });
  await env.BUDGET.put(lastKey, String(now.getTime()), { expirationTtl: 120 });

  const upstream = await fetch(UPSTREAM + "/realtime/client_secrets", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: "Bearer " + env.SIGNSPEAK_API_KEY,
    },
    body: JSON.stringify({
      session: {
        modalities: ["slr"],
        slr: { model: env.IRIS_MODEL || "iris.5.glance" },
      },
    }),
  });

  if (!upstream.ok) {
    const status = upstream.status === 429 ? 429 : 502;
    return json({ error: "upstream_error", upstream_status: upstream.status }, status, cors);
  }

  const body = await upstream.json();
  const cs = body.client_secret;
  const secret =
    (typeof cs === "string" ? cs : cs && cs.value) ||
    body.value ||
    body.secret ||
    (body.data && (body.data.client_secret || body.data.value)) ||
    null;

  if (!secret || String(secret).indexOf("s8k_cs_") !== 0) {
    return json({ error: "unexpected_upstream_response" }, 502, cors);
  }

  return json(
    {
      client_secret: secret,
      expires_at: (cs && cs.expires_at) || body.expires_at || null,
      ice_servers: body.ice_servers || [],
      model: (body.session && body.session.slr && body.session.slr.model) || env.IRIS_MODEL || "iris.5.glance",
      used_minutes: used,
      max_minutes: maxMinutes,
    },
    200,
    cors
  );
}

async function handleSessionReport(request, env, cors) {
  if (!authorize(request, env)) {
    return json({ error: "bad_passcode" }, 401, cors);
  }
  let body = {};
  try {
    body = await request.json();
  } catch (err) {
    return json({ error: "bad_json" }, 400, cors);
  }
  const rawMinutes = Number(body.minutes);
  if (!isFinite(rawMinutes) || rawMinutes < 0) {
    return json({ error: "bad_minutes" }, 400, cors);
  }
  // Round up to the next half minute so short sessions are still counted.
  const minutes = Math.min(10, Math.ceil(rawMinutes * 2) / 2);
  const now = new Date();
  const key = usageKey(now);
  const used = Number((await env.BUDGET.get(key)) || "0");
  const next = Math.round((used + minutes) * 100) / 100;
  await env.BUDGET.put(key, String(next), { expirationTtl: 60 * 60 * 24 * 62 });
  const maxMinutes = Number(env.MAX_MINUTES || 150);
  return json({ used_minutes: next, max_minutes: maxMinutes, remaining_minutes: Math.max(0, Math.round((maxMinutes - next) * 100) / 100) }, 200, cors);
}

async function handleUsage(request, env, cors) {
  if (!authorize(request, env)) {
    return json({ error: "bad_passcode" }, 401, cors);
  }
  const now = new Date();
  const used = await readUsedMinutes(env, now);
  const maxMinutes = Number(env.MAX_MINUTES || 150);
  const windowOpen = !(env.JUDGING_START && now < new Date(env.JUDGING_START) && env.DEMO_OPEN !== "true");
  return json(
    {
      used_minutes: used,
      max_minutes: maxMinutes,
      remaining_minutes: Math.max(0, Math.round((maxMinutes - used) * 100) / 100),
      window_open: windowOpen,
    },
    200,
    cors
  );
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function usageKey(date) {
  return "usage:" + date.getUTCFullYear() + "-" + String(date.getUTCMonth() + 1).padStart(2, "0");
}

async function readUsedMinutes(env, date) {
  const v = await env.BUDGET.get(usageKey(date));
  return Number(v || "0");
}

function authorize(request, env) {
  const supplied = request.headers.get("x-demo-passcode") || "";
  const expected = env.DEMO_PASSCODE || "";
  if (!expected) return false;
  return timingSafeEqual(supplied, expected);
}

function timingSafeEqual(a, b) {
  const enc = new TextEncoder();
  const x = enc.encode(String(a));
  const y = enc.encode(String(b));
  if (x.length !== y.length) return false;
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

function corsHeaders(origin, env) {
  const allowed = env.ALLOWED_ORIGIN || "";
  const ok = allowed && origin === allowed ? origin : allowed ? "null" : "*";
  return {
    "Access-Control-Allow-Origin": ok,
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "content-type, x-demo-passcode",
    "Access-Control-Max-Age": "600",
    "Cache-Control": "no-store",
  };
}

function json(data, status, headers) {
  return new Response(JSON.stringify(data), {
    status: status || 200,
    headers: Object.assign({ "content-type": "application/json; charset=utf-8" }, headers || {}),
  });
}
