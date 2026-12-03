import { apiFetch } from "./api";

interface AssetsBinding {
  fetch(request: Request): Promise<Response>;
}

interface Env {
  ASSETS: AssetsBinding;
  DB?: unknown;
  CLERK_SECRET_KEY?: string;
  ADMIN_BOOTSTRAP_EMAIL?: string;
  RESEND_API_KEY?: string;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/api" || url.pathname.startsWith("/api/")) {
      return apiFetch(request, env as Parameters<typeof apiFetch>[1]);
    }
    return env.ASSETS.fetch(request);
  },
};
