/**
 * Cloudflare Worker entry point for the public site.
 *
 * The Express API (PDF generation, canvas, Google Storage, Replit
 * connectors, PostgreSQL) cannot run inside Cloudflare Workers, so the
 * Worker serves the built SPA from the assets binding and forwards every
 * `/api/*` request to the Node API through the `API_ORIGIN` variable.
 *
 * Forwarding keeps the browser on a single origin: Clerk cookies stay
 * first-party and the Clerk proxy in the API (`/api/__clerk`) keeps
 * working because `X-Forwarded-Host` carries the public hostname.
 */

// Minimal runtime types so the frontend type-check does not depend on
// @cloudflare/workers-types, which is only needed by Wrangler.
interface AssetsBinding {
  fetch(request: Request): Promise<Response>;
}

interface Env {
  ASSETS: AssetsBinding;
  API_ORIGIN?: string;
}

const HOP_BY_HOP_HEADERS = [
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
];

function publicUrl(request: Request): URL {
  return new URL(request.url);
}

function upstreamRequestHeaders(request: Request, url: URL): Headers {
  const headers = new Headers(request.headers);
  for (const name of HOP_BY_HOP_HEADERS) headers.delete(name);
  headers.set("X-Forwarded-Host", url.host);
  headers.set("X-Forwarded-Proto", url.protocol.replace(":", ""));
  const clientIp = request.headers.get("CF-Connecting-IP");
  if (clientIp) headers.set("X-Forwarded-For", clientIp);
  return headers;
}

/** Cookies must not carry the API host's Domain attribute, or the browser
 * would refuse them for the Cloudflare hostname. */
function stripCookieDomain(cookie: string): string {
  return cookie.replace(/;\s*domain=[^;]*/gi, "");
}

function downstreamResponseHeaders(upstream: Response, origin: URL): Headers {
  const headers = new Headers(upstream.headers);
  for (const name of HOP_BY_HOP_HEADERS) headers.delete(name);

  const cookies = upstream.headers.getSetCookie?.() ?? [];
  if (cookies.length > 0) {
    headers.delete("set-cookie");
    for (const cookie of cookies) headers.append("set-cookie", stripCookieDomain(cookie));
  }

  const location = headers.get("location");
  if (location) {
    try {
      const parsed = new URL(location, origin);
      if (parsed.host === origin.host) headers.set("location", parsed.pathname + parsed.search + parsed.hash);
    } catch {
      // Relative or malformed Location: keep it untouched.
    }
  }

  return headers;
}

async function proxyToApi(request: Request, env: Env, url: URL): Promise<Response> {
  const configured = env.API_ORIGIN?.trim();
  if (!configured) {
    return Response.json(
      { error: "API_ORIGIN não configurada neste Worker. Defina a URL pública do servidor Node." },
      { status: 500 },
    );
  }

  const origin = new URL(configured);
  const target = new URL(url.pathname + url.search, origin);
  const method = request.method.toUpperCase();

  const init: RequestInit = {
    method,
    headers: upstreamRequestHeaders(request, url),
    redirect: "manual",
  };
  if (method !== "GET" && method !== "HEAD") init.body = request.body;

  const upstream = await fetch(target, init);

  return new Response(upstream.body, {
    status: upstream.status,
    statusText: upstream.statusText,
    headers: downstreamResponseHeaders(upstream, origin),
  });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = publicUrl(request);
    if (url.pathname === "/api" || url.pathname.startsWith("/api/")) {
      return proxyToApi(request, env, url);
    }
    return env.ASSETS.fetch(request);
  },
};
