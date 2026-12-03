import { createClerkClient } from "@clerk/backend";

interface D1Result<T = Record<string, unknown>> {
  results: T[];
  success: boolean;
  meta?: Record<string, unknown>;
}

interface D1Statement {
  bind(...values: unknown[]): D1Statement;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<D1Result<T>>;
  run(): Promise<{ success: boolean; meta?: Record<string, unknown> }>;
}

interface D1Database {
  prepare(sql: string): D1Statement;
  batch(statements: D1Statement[]): Promise<unknown[]>;
}

interface Env {
  DB?: D1Database;
  CLERK_SECRET_KEY?: string;
  CLERK_PUBLISHABLE_KEY?: string;
  VITE_CLERK_PUBLISHABLE_KEY?: string;
  ADMIN_BOOTSTRAP_EMAIL?: string;
  RESEND_API_KEY?: string;
}

type User = { id: string; email: string; platformAdmin: boolean };
type Access = User & { companyId: string; role: string; unitIds: string[]; modules: string[] };

const json = (data: unknown, init: ResponseInit = {}) => Response.json(data, {
  headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", ...(init.headers ?? {}) },
  ...init,
});
const error = (status: number, message: string) => json({ error: message }, { status });
const id = () => crypto.randomUUID();
const asArray = (value: unknown): string[] => Array.isArray(value) ? value.map(String) : [];
const asObject = (value: unknown): Record<string, unknown> => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
const parseJson = (value: unknown, fallback: unknown = {}) => { try { return value == null ? fallback : JSON.parse(String(value)); } catch { return fallback; } };
const row = (r: Record<string, unknown>) => Object.fromEntries(Object.entries(r).map(([key, value]) => [key.replace(/_([a-z])/g, (_, c) => String(c).toUpperCase()), typeof value === "string" && /^[{[]/.test(value) ? parseJson(value) : value]));

function db(env: Env): D1Database {
  if (!env.DB) throw new Error("D1 não está configurado neste Worker.");
  return env.DB;
}

async function clerkUser(userId: string, env: Env): Promise<{ email: string }> {
  if (!env.CLERK_SECRET_KEY) throw new Error("CLERK_SECRET_KEY não está configurada no Cloudflare.");
  const response = await fetch(`https://api.clerk.com/v1/users/${encodeURIComponent(userId)}`, { headers: { Authorization: `Bearer ${env.CLERK_SECRET_KEY}` } });
  if (!response.ok) throw new Error("Não foi possível consultar o utilizador no Clerk.");
  const data = await response.json() as { email_addresses?: { id: string; email_address: string; verification?: { status?: string } }[]; primary_email_address_id?: string };
  const primary = data.email_addresses?.find(item => item.id === data.primary_email_address_id && item.verification?.status === "verified") ?? data.email_addresses?.find(item => item.verification?.status === "verified");
  if (!primary?.email_address) throw new Error("Confirme o seu e-mail no Clerk antes de continuar.");
  return { email: primary.email_address.toLowerCase() };
}

async function currentUser(request: Request, env: Env): Promise<User> {
  const publishableKey = env.CLERK_PUBLISHABLE_KEY || env.VITE_CLERK_PUBLISHABLE_KEY;
  const clerkClient = createClerkClient({
    secretKey: env.CLERK_SECRET_KEY,
    publishableKey,
  });
  const state = await clerkClient.authenticateRequest(request);
  if (!state.isAuthenticated) throw Object.assign(new Error("Entre na plataforma para continuar."), { status: 401 });
  const auth = state.toAuth();
  const userId = auth.userId;
  const profile = await clerkUser(userId, env);
  const database = db(env);
  let existing = await database.prepare("SELECT id,email,platform_admin FROM vc_users WHERE id=?1").bind(userId).first<Record<string, unknown>>();
  const bootstrap = env.ADMIN_BOOTSTRAP_EMAIL?.trim().toLowerCase();
  const platformAdmin = Boolean(existing?.platform_admin) || (!existing && bootstrap === profile.email);
  await database.prepare("INSERT INTO vc_users(id,email,platform_admin) VALUES(?1,?2,?3) ON CONFLICT(id) DO UPDATE SET email=excluded.email").bind(userId, profile.email, platformAdmin ? 1 : 0).run();
  existing = await database.prepare("SELECT id,email,platform_admin FROM vc_users WHERE id=?1").bind(userId).first<Record<string, unknown>>();
  return { id: userId, email: profile.email, platformAdmin: Boolean(existing?.platform_admin) };
}

async function access(request: Request, env: Env, companyId: string): Promise<Access> {
  const user = await currentUser(request, env);
  const company = await db(env).prepare("SELECT id FROM vc_companies WHERE id=?1").bind(companyId).first();
  if (!company) throw Object.assign(new Error("Empresa não encontrada."), { status: 404 });
  const member = await db(env).prepare("SELECT role,unit_ids,modules FROM vc_members WHERE company_id=?1 AND email=?2 AND enabled=1").bind(companyId, user.email).first<Record<string, unknown>>();
  if (!member && !user.platformAdmin) throw Object.assign(new Error("Empresa não autorizada."), { status: 403 });
  return { ...user, companyId, role: String(member?.role ?? "platform_admin"), unitIds: asArray(parseJson(member?.unit_ids, [])), modules: asArray(parseJson(member?.modules, [])) };
}

const moduleFor = (kind: string) => ({ unit: "settings", license: "licenses", condition: "conditions", obligation: "obligations", requirement: "obligations", waste: "waste", mtr: "waste", cdf: "waste", supplier: "waste", ibama: "ibama", tcfa: "ibama", rapp: "ibama", monitoring: "monitoring", audit: "audits", action: "actions", task: "actions" } as Record<string, string>)[kind] ?? kind;
function allowed(a: Access, module: string, write = false) { if (a.platformAdmin || a.role === "company_admin") return; if (a.modules.length && !a.modules.includes(module)) throw Object.assign(new Error("Você não possui permissão para este módulo."), { status: 403 }); if (write && a.role === "collaborator" && !["documents", "actions"].includes(module)) throw Object.assign(new Error("Seu perfil permite apenas consultar este módulo."), { status: 403 }); }
function visible(a: Access, unitId: string | null) { return !a.unitIds.length || (!!unitId && a.unitIds.includes(unitId)); }
function cleanRecord(r: Record<string, unknown>) { return row({ ...r, related_ids: parseJson(r.related_ids, []) }); }
async function recordList(a: Access) {
  const result = await dbFor(a).prepare("SELECT r.*, COALESCE((SELECT json_group_array(to_id) FROM vc_links WHERE from_id=r.id),'[]') related_ids FROM vc_records r WHERE company_id=?1 AND archived=0 ORDER BY created_at DESC").bind(a.companyId).all<Record<string, unknown>>();
  return result.results.filter(r => visible(a, r.kind === "unit" ? String(r.id) : (r.unit_id as string | null)) && (a.platformAdmin || a.role === "company_admin" || !a.modules.length || a.modules.includes(moduleFor(String(r.kind))))).map(cleanRecord);
}
function dbFor(a: Access): D1Database { return (a as Access & { __db?: D1Database }).__db!; }

async function handleControl(request: Request, env: Env, path: string): Promise<Response> {
  if (!env.DB) return error(503, "A base de dados D1 ainda não foi configurada no Cloudflare.");
  const segments = path.replace(/^\/api\/control\/?/, "").split("/").filter(Boolean);
  const user = await currentUser(request, env);
  if (segments[0] === "me") {
    const companies = user.platformAdmin
      ? await db(env).prepare("SELECT id,name,data,'platform_admin' role FROM vc_companies ORDER BY name").all<Record<string, unknown>>()
      : await db(env).prepare("SELECT c.id,c.name,c.data,m.role FROM vc_companies c JOIN vc_members m ON m.company_id=c.id WHERE m.email=?1 AND m.enabled=1 ORDER BY c.name").bind(user.email).all<Record<string, unknown>>();
    return json({ userId: user.id, email: user.email, platformAdmin: user.platformAdmin, companies: companies.results.map(row) });
  }
  if (segments[0] === "companies" && request.method === "POST") {
    if (!user.platformAdmin) return error(403, "Somente o administrador da plataforma pode cadastrar empresas.");
    const body = asObject(await request.json()); const companyId = id(); const name = String(body.name ?? "").trim(); if (!name) return error(400, "Informe o nome da empresa.");
    await db(env).batch([db(env).prepare("INSERT INTO vc_companies(id,name,data) VALUES(?1,?2,?3)").bind(companyId, name, JSON.stringify(asObject(body.data))), db(env).prepare("INSERT INTO vc_members(id,company_id,email,role,unit_ids,modules,enabled) VALUES(?1,?2,?3,'company_admin','[]','[]',1)").bind(id(), companyId, user.email)]);
    return json({ id: companyId, name, data: asObject(body.data), role: "platform_admin" }, { status: 201 });
  }
  if (!segments[0]) return error(404, "Endpoint não encontrado.");
  const companyId = segments[0];
  const a = Object.assign(await access(request, env, companyId), { __db: db(env) }) as Access & { __db: D1Database };
  if (segments[1] === "records" && request.method === "GET") {
    const url = new URL(request.url); let records = await recordList(a); const kind = url.searchParams.get("kind"); const unitId = url.searchParams.get("unitId"); const search = url.searchParams.get("search")?.toLowerCase(); if (kind) records = records.filter(r => r.kind === kind); if (unitId) records = records.filter(r => r.unitId === unitId || r.id === unitId); if (search) records = records.filter(r => `${r.title} ${r.description} ${JSON.stringify(r.data)}`.toLowerCase().includes(search)); return json(records);
  }
  if (segments[1] === "records" && request.method === "POST") {
    const body = asObject(await request.json()); const kind = String(body.kind ?? ""); allowed(a, moduleFor(kind), true); const recordId = id(); const unitId = body.unitId ? String(body.unitId) : null; const now = new Date().toISOString(); await db(env).prepare("INSERT INTO vc_records(id,company_id,kind,title,description,status,unit_id,responsible,due_date,parent_id,document_id,data,created_by,created_at,updated_at) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?14)").bind(recordId, companyId, kind, String(body.title ?? ""), String(body.description ?? ""), String(body.status ?? "Aberta"), unitId, String(body.responsible ?? ""), body.dueDate ? String(body.dueDate) : null, body.parentId ? String(body.parentId) : null, body.documentId ? String(body.documentId) : null, JSON.stringify(asObject(body.data)), a.id, now).run(); return json({ ...body, id: recordId, companyId, createdBy: a.id, relatedIds: asArray(body.relatedIds) }, { status: 201 });
  }
  if (segments[1] === "records" && segments[2] && request.method === "PATCH") {
    const recordId = segments[2]; const existing = await db(env).prepare("SELECT * FROM vc_records WHERE id=?1 AND company_id=?2 AND archived=0").bind(recordId, companyId).first<Record<string, unknown>>(); if (!existing) return error(404, "Registro não encontrado.");
    const body = asObject(await request.json()); const kind = String(body.kind ?? existing.kind); allowed(a, moduleFor(kind), true); const now = new Date().toISOString();
    await db(env).prepare("UPDATE vc_records SET title=?3,description=?4,status=?5,unit_id=?6,responsible=?7,due_date=?8,parent_id=?9,document_id=?10,data=?11,updated_at=?12 WHERE id=?1 AND company_id=?2").bind(recordId, companyId, String(body.title ?? existing.title), String(body.description ?? existing.description ?? ""), String(body.status ?? existing.status ?? "Aberta"), body.unitId ?? existing.unit_id ?? null, String(body.responsible ?? existing.responsible ?? ""), body.dueDate ?? existing.due_date ?? null, body.parentId ?? existing.parent_id ?? null, body.documentId ?? existing.document_id ?? null, JSON.stringify(asObject(body.data ?? parseJson(existing.data))), now).run();
    const updated = await db(env).prepare("SELECT * FROM vc_records WHERE id=?1").bind(recordId).first<Record<string, unknown>>(); return json(cleanRecord(updated ?? existing));
  }
  if (segments[1] === "records" && segments[2] && request.method === "DELETE") {
    const recordId = segments[2]; const existing = await db(env).prepare("SELECT id,kind FROM vc_records WHERE id=?1 AND company_id=?2 AND archived=0").bind(recordId, companyId).first<Record<string, unknown>>(); if (!existing) return error(404, "Registro não encontrado."); allowed(a, moduleFor(String(existing.kind)), true); await db(env).prepare("UPDATE vc_records SET archived=1,updated_at=?1 WHERE id=?2 AND company_id=?3").bind(new Date().toISOString(), recordId, companyId).run(); return new Response(null, { status: 204 });
  }
  if (segments[1] === "overview" && request.method === "GET") { const records = await recordList(a); const active = records.filter(r => !["Concluída", "Concluído", "Cancelada", "Cancelado", "Rejeitada", "Rejeitado", "Arquivada", "Arquivado"].includes(String(r.status))); const counts: Record<string, number> = { totalRecords: records.length, totalDocuments: 0, documents: 0, overdue: 0, dueSoon: 0, pendingValidation: 0, openTasks: active.filter(r => ["task", "action"].includes(String(r.kind))).length, expiredDocuments: 0, expiringDocuments: 0 }; for (const kind of ["license", "condition", "obligation", "task", "action", "monitoring", "mtr", "cdf"]) counts[kind] = active.filter(r => r.kind === kind).length; return json({ counts, attention: active.filter(r => r.dueDate).slice(0, 100), byCategory: Object.entries(records.reduce((x: Record<string, number>, r) => { x[String(r.kind)] = (x[String(r.kind)] ?? 0) + 1; return x; }, {})).map(([name, value]) => ({ name, value })), timeline: [] }); }
  if (segments[1] === "activity" && request.method === "GET") { const result = await db(env).prepare("SELECT * FROM vc_activity WHERE company_id=?1 ORDER BY created_at DESC LIMIT 500").bind(companyId).all<Record<string, unknown>>(); return json(result.results.map(row)); }
  if (["documents", "alerts", "notifications", "integrations"].includes(String(segments[1]))) return error(503, "Esta funcionalidade está em preparação para R2/Resend e não utiliza o Replit.");
  return error(404, "Endpoint não encontrado.");
}

export async function apiFetch(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  try {
    if (url.pathname === "/api/healthz") return json({ status: "ok" });
    if (!url.pathname.startsWith("/api/control")) return error(404, "Endpoint não encontrado.");
    if (request.method !== "GET" && request.method !== "HEAD" && request.headers.get("Origin") && request.headers.get("Origin") !== url.origin) return error(403, "Origem não autorizada.");
    return await handleControl(request, env, url.pathname);
  } catch (cause) {
    const status = Number((cause as { status?: number }).status) || 500;
    return error(status, status >= 500 ? (cause instanceof Error ? cause.message : "Não foi possível concluir a operação.") : String((cause as Error).message));
  }
}
