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
  ADMIN_USER_IDS?: string;
  RESEND_API_KEY?: string;
  RESEND_FROM_EMAIL?: string;
  R2_DOCUMENTS_BUCKET?: R2Bucket;
  SUPABASE_URL?: string;
  SUPABASE_SECRET_KEY?: string;
  SUPABASE_SERVICE_ROLE_KEY?: string;
}

interface R2Bucket {
  put(key: string, value: ReadableStream | ArrayBuffer | ArrayBufferView | string, options?: Record<string, unknown>): Promise<unknown>;
  head(key: string): Promise<{ size?: number; httpMetadata?: Record<string, unknown> } | null>;
  get(key: string): Promise<{ body: ReadableStream; httpEtag?: string; httpMetadata?: Record<string, unknown> } | null>;
}

type User = { id: string; email: string; platformAdmin: boolean };
type Access = User & { companyId: string; role: string; unitIds: string[]; modules: string[] };
type DeleteStage = "LOOKUP" | "STORAGE_DELETE" | "STORAGE_VERIFY" | "D1_CLEANUP";
class DeleteStageError extends Error {
  constructor(readonly stage: DeleteStage, message: string) { super(message); }
}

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
const uploadToken = (filename: string, size: number, contentType: string) => `${id()}_${btoa(unescape(encodeURIComponent(JSON.stringify({ filename, size, contentType })))).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "")}`;
const uploadInfo = (token: string) => { try { const encoded = token.split("_").slice(1).join("_").replaceAll("-", "+").replaceAll("_", "/"); return JSON.parse(decodeURIComponent(escape(atob(encoded + "=".repeat((4 - encoded.length % 4) % 4))))) as { filename?: string; size?: number; contentType?: string }; } catch { return {}; } };
function storageConfigured(env: Env) { return Boolean(env.SUPABASE_URL && (env.SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_ROLE_KEY)); }
function storageHeaders(env: Env, extra: Record<string, string> = {}) { const key = env.SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_ROLE_KEY || ""; return { apikey: key, Authorization: `Bearer ${key}`, ...extra }; }
function storageUrl(env: Env, path: string) { return `${String(env.SUPABASE_URL).replace(/\/$/, "")}/storage/v1/${path}`; }
function storageObjectPath(path: string) { return path.split("/").map(encodeURIComponent).join("/"); }
async function deleteStorageObject(env: Env, objectPath: string) {
  const started = Date.now();
  const url = storageUrl(env, "object/verdant-control-documents");
  let response: Response;
  try {
    response = await fetch(url, { method: "DELETE", headers: storageHeaders(env, { "Content-Type": "application/json" }), body: JSON.stringify({ prefixes: [objectPath] }), signal: AbortSignal.timeout(10000) });
  } catch (cause) {
    console.error("document-delete-stage", { stage: "STORAGE_DELETE", operation: "remove-object-prefix", objectPath, durationMs: Date.now() - started, status: null, body: "", error: cause instanceof Error ? cause.message : String(cause) });
    throw new DeleteStageError("STORAGE_DELETE", "Não foi possível remover o arquivo armazenado.");
  }
  const body = await response.text();
  const safeBody = body.slice(0, 500);
  console.info("document-delete-stage", { stage: "STORAGE_DELETE", operation: "remove-object-prefix", objectPath, durationMs: Date.now() - started, status: response.status, body: safeBody });
  if (!response.ok) throw new DeleteStageError("STORAGE_DELETE", "Não foi possível remover o arquivo armazenado.");
  console.info("document-delete-stage", { stage: "STORAGE_VERIFY", operation: "delete-response-accepted", objectPath, durationMs: Date.now() - started, status: response.status, body: safeBody });
}

function db(env: Env): D1Database {
  if (!env.DB) throw new Error("D1 não está configurado neste Worker.");
  return env.DB;
}

async function clerkUser(userId: string, env: Env): Promise<{ email: string }> {
  if (!env.CLERK_SECRET_KEY) throw new Error("CLERK_SECRET_KEY não está configurada no Cloudflare.");
  const response = await fetch(`https://api.clerk.com/v1/users/${encodeURIComponent(userId)}`, { headers: { Authorization: `Bearer ${env.CLERK_SECRET_KEY}` } });
  if (!response.ok) throw new Error("Não foi possível consultar o usuário no Clerk.");
  const data = await response.json() as { email_addresses?: { id: string; email_address: string; verification?: { status?: string } }[]; primary_email_address_id?: string };
  const primary = data.email_addresses?.find(item => item.id === data.primary_email_address_id && item.verification?.status === "verified") ?? data.email_addresses?.find(item => item.verification?.status === "verified");
  if (!primary?.email_address) throw new Error("Confirme o seu e-mail no Clerk antes de continuar.");
  return { email: primary.email_address.toLowerCase() };
}

async function authenticatedIdentity(request: Request, env: Env): Promise<User> {
  const publishableKey = env.CLERK_PUBLISHABLE_KEY || env.VITE_CLERK_PUBLISHABLE_KEY;
  const clerkClient = createClerkClient({ secretKey: env.CLERK_SECRET_KEY, publishableKey });
  const state = await clerkClient.authenticateRequest(request);
  if (!state.isAuthenticated) throw Object.assign(new Error("Entre na plataforma para continuar."), { status: 401 });
  const userId = state.toAuth().userId;
  const profile = await clerkUser(userId, env);
  return { id: userId, email: profile.email, platformAdmin: false };
}

async function currentUser(request: Request, env: Env): Promise<User> {
  const identity = await authenticatedIdentity(request, env);
  const userId = identity.id;
  const profile = { email: identity.email };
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

const moduleFor = (kind: string) => ({ unit: "settings", license: "licenses", condition: "conditions", obligation: "obligations", requirement: "obligations", waste: "waste", mtr: "waste", cdf: "waste", dmr: "waste", supplier: "waste", ibama: "ibama", tcfa: "ibama", rapp: "ibama", monitoring: "monitoring", audit: "audits", action: "actions", task: "actions" } as Record<string, string>)[kind] ?? kind;
function allowed(a: Access, module: string, write = false) { if (a.platformAdmin || a.role === "company_admin") return; if (a.modules.length && !a.modules.includes(module)) throw Object.assign(new Error("Você não possui permissão para este módulo."), { status: 403 }); if (write && a.role === "collaborator" && !["documents", "actions"].includes(module)) throw Object.assign(new Error("Seu perfil permite apenas consultar este módulo."), { status: 403 }); }
function visible(a: Access, unitId: string | null) { return !a.unitIds.length || (!!unitId && a.unitIds.includes(unitId)); }
function cleanRecord(r: Record<string, unknown>) { return row({ ...r, related_ids: parseJson(r.related_ids, []) }); }
function cleanDocument(r: Record<string, unknown>) {
  return row({ ...r, analysis: parseJson(r.analysis, null) });
}
function cleanAlert(r: Record<string, unknown>) {
  return row({ ...r, offsets: parseJson(r.offsets, []), recipients: parseJson(r.recipients, []), cc: parseJson(r.cc, []), enabled: Boolean(r.enabled) });
}
function cleanNotification(r: Record<string, unknown>, attempts: Record<string, unknown>[]) {
  return row({ ...r, cc: parseJson(r.cc, []), attempts: attempts.map((attempt) => row({ ...attempt, cc: parseJson(attempt.cc, []) })) });
}
function documentVisible(a: Access, document: Record<string, unknown>) {
  return visible(a, (document.unit_id as string | null) ?? null) && (a.platformAdmin || a.role === "company_admin" || !a.modules.length || a.modules.includes("documents"));
}
async function documentFamily(database: D1Database, companyId: string, documentId: string) {
  const result = await database.prepare("SELECT * FROM vc_documents WHERE company_id=?1 ORDER BY created_at ASC").bind(companyId).all<Record<string, unknown>>();
  const all = result.results;
  const ids = new Set([documentId]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const document of all) {
      if (document.previous_id && ids.has(String(document.previous_id)) && !ids.has(String(document.id))) {
        ids.add(String(document.id)); changed = true;
      }
      if (document.id && ids.has(String(document.id)) && document.previous_id && !ids.has(String(document.previous_id))) {
        ids.add(String(document.previous_id)); changed = true;
      }
    }
  }
  return all.filter((document) => ids.has(String(document.id)));
}
function recordUsesDocuments(record: Record<string, unknown>, ids: Set<string>) {
  if (record.document_id && ids.has(String(record.document_id))) return true;
  const data = asObject(parseJson(record.data, {}));
  const relatedIds = [...asArray(data.documentIds), ...(data.documentId ? [String(data.documentId)] : [])];
  return relatedIds.some((documentId) => ids.has(documentId));
}
async function documentDependencies(database: D1Database, companyId: string, documents: Record<string, unknown>[]) {
  const ids = new Set(documents.map((document) => String(document.id)));
  const records = (await database.prepare("SELECT id,title,kind,document_id,data FROM vc_records WHERE company_id=?1").bind(companyId).all<Record<string, unknown>>()).results.filter((record) => recordUsesDocuments(record, ids));
  const alerts = (await database.prepare("SELECT id,target_id,target_type,subject,message FROM vc_alerts WHERE company_id=?1 AND target_type='document'").bind(companyId).all<Record<string, unknown>>()).results.filter((alert) => ids.has(String(alert.target_id)));
  return { ids, records, alerts };
}
function diagnosticPathVariants(path: string) {
  const segments = path.split("/");
  const once = segments.map(encodeURIComponent).join("/");
  const twice = segments.map((segment) => encodeURIComponent(encodeURIComponent(segment))).join("/");
  const token = segments.at(-1) ?? "";
  const underscore = token.indexOf("_");
  const variants = new Set([path, once, twice]);
  if (underscore > 0) {
    const prefix = token.slice(0, underscore);
    const info = uploadInfo(token);
    if (info.filename) {
      const jsonInfo = JSON.stringify({ filename: info.filename, size: info.size, contentType: info.contentType });
      const base64 = btoa(unescape(encodeURIComponent(jsonInfo)));
      for (const encoded of [base64, base64.replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", ""), base64.replaceAll("=", "")]) variants.add([...segments.slice(0, -1), `${prefix}_${encoded}`].join("/"));
    }
  }
  return [...variants];
}
async function probeStoragePath(env: Env, path: string) {
  const response = await fetch(storageUrl(env, `object/authenticated/verdant-control-documents/${storageObjectPath(path)}`), { headers: storageHeaders(env, { Range: "bytes=0-0" }), signal: AbortSignal.timeout(10000) });
  if (response.ok) return { path, exists: true, status: response.status, error: null };
  return { path, exists: false, status: response.status, error: (await response.text()).slice(0, 240) };
}
async function listStorageObjects(env: Env, prefix: string) {
  const output: Record<string, unknown>[] = [];
  for (let offset = 0; ; offset += 1000) {
    const response = await fetch(storageUrl(env, "object/list/verdant-control-documents"), { method: "POST", headers: storageHeaders(env, { "Content-Type": "application/json" }), body: JSON.stringify({ prefix, limit: 1000, offset, sortBy: { column: "name", order: "asc" } }), signal: AbortSignal.timeout(15000) });
    if (!response.ok) throw new Error("Não foi possível listar os objetos do armazenamento.");
    const page = await response.json() as Record<string, unknown>[];
    output.push(...page);
    if (page.length < 1000) break;
  }
  return output;
}
async function storageDiagnostic(request: Request, env: Env) {
  if (!storageConfigured(env)) return error(503, "O armazenamento de documentos não está configurado.");
  const identity = await authenticatedIdentity(request, env);
  const allowedAdmins = String(env.ADMIN_USER_IDS ?? "").split(/[\s,;]+/).map((value) => value.trim().toLowerCase()).filter(Boolean);
  if (!allowedAdmins.length || (!allowedAdmins.includes(identity.id.toLowerCase()) && !allowedAdmins.includes(identity.email))) return error(403, "Acesso não autorizado.");
  const rows = (await db(env).prepare("SELECT id,company_id,version,previous_id,object_path,size,filename,created_at FROM vc_documents ORDER BY company_id,created_at").bind().all<Record<string, unknown>>()).results;
  const companies = [...new Set(rows.map((row) => String(row.company_id)))];
  const bucketObjects: Record<string, unknown>[] = [];
  for (const companyId of companies) bucketObjects.push(...await listStorageObjects(env, `companies/${companyId}/`));
  const referenced = new Set(rows.map((row) => String(row.object_path)));
  const documents = [];
  for (const row of rows) {
    const variants = diagnosticPathVariants(String(row.object_path));
    const probes = [];
    let match: { path: string; exists: boolean; status: number; error: string | null } | null = null;
    for (const variant of variants) { const probe = await probeStoragePath(env, variant); probes.push(probe); if (probe.exists && !match) match = probe; }
    const uuidPrefix = String(row.object_path).split("/").at(-1)?.split("_")[0] ?? "";
    const sameUuid = bucketObjects.filter((object) => String(object.name ?? "").split("/").at(-1)?.startsWith(`${uuidPrefix}_`)).map((object) => object.name);
    documents.push({ id: row.id, companyId: row.company_id, version: row.version, previousId: row.previous_id, objectPath: row.object_path, size: row.size, filename: row.filename, createdAt: row.created_at, objectExists: Boolean(match), matchedPath: match?.path ?? null, probes, sameUuidObjects: sameUuid });
  }
  const listed = bucketObjects.map((object) => ({ name: object.name, size: asObject(object.metadata).size ?? object.size ?? null, createdAt: object.created_at ?? object.createdAt ?? null, referenced: referenced.has(String(object.name)), orphan: !referenced.has(String(object.name)) }));
  return json({ documents, bucketObjects: listed, summary: { docsComObjecto: documents.filter((document) => document.objectExists).length, docsSemObjecto: documents.filter((document) => !document.objectExists).length, objectosOrfaos: listed.filter((object) => object.orphan).length } });
}
function notificationTargetTitle(targetType: string, targetId: string, document: Record<string, unknown> | null, record: Record<string, unknown> | null) {
  return targetType === "document" ? String(document?.name ?? "Documento") : String(record?.title ?? "Obrigação");
}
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
  if (segments[1] === "documents" && segments.length === 2 && request.method === "GET") {
    allowed(a, "documents");
    const result = await db(env).prepare("SELECT * FROM vc_documents WHERE company_id=?1 ORDER BY created_at DESC").bind(companyId).all<Record<string, unknown>>();
    return json(result.results.filter((document) => documentVisible(a, document)).map(cleanDocument));
  }
  if (segments[1] === "documents" && segments[2] && segments[3] === "dependencies" && request.method === "GET") {
    allowed(a, "documents");
    const selected = await db(env).prepare("SELECT * FROM vc_documents WHERE id=?1 AND company_id=?2").bind(segments[2], companyId).first<Record<string, unknown>>();
    if (!selected || !documentVisible(a, selected)) return error(404, "Documento não encontrado.");
    const family = await documentFamily(db(env), companyId, segments[2]);
    const dependencies = await documentDependencies(db(env), companyId, family);
    return json({
      documents: family.map((document) => ({ id: document.id, name: document.name, filename: document.filename, version: document.version })),
      records: dependencies.records.map((record) => ({ id: record.id, title: record.title, kind: record.kind })),
      alerts: dependencies.alerts.map((alert) => ({ id: alert.id, subject: alert.subject || "Alerta sem assunto" })),
    });
  }
  if (segments[1] === "documents" && segments[2] && request.method === "DELETE") {
    allowed(a, "documents", true);
    if (!storageConfigured(env)) return error(503, "O armazenamento de documentos não está disponível neste momento. O documento não foi excluído.");
    let selected: Record<string, unknown> | null;
    let family: Record<string, unknown>[];
    let dependencies: { ids: Set<string>; records: Record<string, unknown>[]; alerts: Record<string, unknown>[] };
    try {
      selected = await db(env).prepare("SELECT * FROM vc_documents WHERE id=?1 AND company_id=?2").bind(segments[2], companyId).first<Record<string, unknown>>();
      if (!selected || !documentVisible(a, selected)) return error(404, "Documento não encontrado.");
      family = await documentFamily(db(env), companyId, segments[2]);
      dependencies = await documentDependencies(db(env), companyId, family);
    } catch (cause) {
      console.error("document-delete-stage", { stage: "LOOKUP", operation: "load-document-family", companyId, documentId: segments[2], error: cause instanceof Error ? cause.message : String(cause) });
      return json({ error: "DELETE_FAILED", stage: "LOOKUP" }, { status: 500 });
    }
    const alertIds = dependencies.alerts.map((alert) => String(alert.id));
    const recordIds = dependencies.records.map((record) => String(record.id));
    // As substituições mantêm o histórico na D1, mas removem o objeto físico anterior.
    // Portanto, só a versão selecionada representa o arquivo atualmente existente no Storage.
    try {
      if (selected.object_path) await deleteStorageObject(env, String(selected.object_path));
    } catch (cause) {
      const stage = cause instanceof DeleteStageError ? cause.stage : "STORAGE_DELETE";
      console.error("document-delete-failed", { stage, companyId, documentId: segments[2], error: cause instanceof Error ? cause.message : String(cause) });
      return json({ error: "DELETE_FAILED", stage }, { status: 502 });
    }
    const plans: { label: string; sql: string; statement: D1Statement }[] = [];
    const add = (label: string, sql: string, ...values: unknown[]) => plans.push({ label, sql, statement: db(env).prepare(sql).bind(...values) });
    for (const alertId of alertIds) {
      add(`notification_attempts:${alertId}`, "DELETE FROM vc_notification_attempts WHERE notification_id IN (SELECT id FROM vc_notifications WHERE alert_id=?1)", alertId);
      add(`notifications:${alertId}`, "DELETE FROM vc_notifications WHERE alert_id=?1", alertId);
      add(`alerts:${alertId}`, "DELETE FROM vc_alerts WHERE id=?1 AND company_id=?2", alertId, companyId);
    }
    for (const recordId of recordIds) {
      add(`links:${recordId}`, "DELETE FROM vc_links WHERE from_id=?1 OR to_id=?1", recordId);
      add(`records:${recordId}`, "DELETE FROM vc_records WHERE id=?1 AND company_id=?2", recordId, companyId);
    }
    for (const document of family) add(`documents:${document.id}`, "DELETE FROM vc_documents WHERE id=?1 AND company_id=?2", document.id, companyId);
    try {
      const started = Date.now();
      if (plans.length) await db(env).batch(plans.map((plan) => plan.statement));
      console.info("document-delete-stage", { stage: "D1_CLEANUP", operation: "batch", companyId, documentId: segments[2], durationMs: Date.now() - started, statements: plans.length, status: "ok" });
    } catch (cause) {
      console.error("document-delete-stage", { stage: "D1_CLEANUP", operation: "batch", companyId, documentId: segments[2], statements: plans.map(({ label, sql }) => ({ label, sql })), error: cause instanceof Error ? cause.message : String(cause) });
      return json({ error: "DELETE_FAILED", stage: "D1_CLEANUP" }, { status: 500 });
    }
    return json({ deletedDocuments: family.length, deletedRecords: recordIds.length, deletedAlerts: alertIds.length });
  }
  if (segments[1] === "documents" && request.method === "POST") {
    allowed(a, "documents", true);
    if (!storageConfigured(env)) return error(503, "O armazenamento de documentos ainda não está disponível neste momento.");
    const body = asObject(await request.json()); const uploadId = String(body.uploadId ?? "");
    if (!uploadId) return error(400, "Identificador de upload ausente.");
    const objectPath = `companies/${companyId}/${uploadId}`; const info = uploadInfo(uploadId);
    const metadata = asObject(body); const replacesId = body.replacesId ? String(body.replacesId) : null;
    const uploaded = await fetch(storageUrl(env, `object/info/authenticated/verdant-control-documents/${storageObjectPath(objectPath)}`), { method: "HEAD", headers: storageHeaders(env), signal: AbortSignal.timeout(10000) });
    console.info("document-storage-complete", { operation: "register", objectPathGenerated: objectPath, objectPathStored: objectPath, replacesId, uploadCheckStatus: uploaded.status });
    if (!uploaded.ok) return error(502, "Não foi possível confirmar o envio do documento. Tente novamente.");
    const previous = replacesId ? await db(env).prepare("SELECT id,version,object_path FROM vc_documents WHERE id=?1 AND company_id=?2").bind(replacesId, companyId).first<Record<string, unknown>>() : null;
    const documentId = id(); const version = previous ? Number(previous.version ?? 1) + 1 : 1; const filename = String(info.filename ?? "documento"); const contentType = String(info.contentType ?? "application/octet-stream"); const size = Number(info.size ?? 0);
    await db(env).prepare("INSERT INTO vc_documents(id,company_id,unit_id,name,category,number,responsible,issued_at,expires_at,notes,filename,object_path,content_type,size,version,previous_id,status) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,'Aguardando análise')").bind(documentId, companyId, metadata.unitId ?? null, String(metadata.name ?? filename), String(metadata.category ?? "Outros"), String(metadata.number ?? ""), String(metadata.responsible ?? ""), metadata.issuedAt ?? null, metadata.expiresAt ?? null, String(metadata.notes ?? ""), filename, objectPath, contentType, size, version, replacesId).run();
    if (previous?.object_path && String(previous.object_path) !== objectPath) await deleteStorageObject(env, String(previous.object_path));
    const saved = await db(env).prepare("SELECT * FROM vc_documents WHERE id=?1").bind(documentId).first<Record<string, unknown>>(); return json(cleanDocument(saved ?? {}), { status: 201 });
  }
  if (segments[1] === "documents" && segments[2] && request.method === "PATCH") {
    allowed(a, "documents", true);
    const existing = await db(env).prepare("SELECT * FROM vc_documents WHERE id=?1 AND company_id=?2").bind(segments[2], companyId).first<Record<string, unknown>>();
    if (!existing || !documentVisible(a, existing)) return error(404, "Documento não encontrado.");
    const body = asObject(await request.json());
    const name = String(body.name ?? existing.name).trim();
    const category = String(body.category ?? existing.category).trim();
    if (name.length < 2 || !category) return error(400, "Informe o nome e a categoria do documento.");
    await db(env).prepare("UPDATE vc_documents SET name=?3,category=?4,unit_id=?5,number=?6,responsible=?7,issued_at=?8,expires_at=?9,notes=?10 WHERE id=?1 AND company_id=?2").bind(segments[2], companyId, name, category, body.unitId ?? existing.unit_id ?? null, String(body.number ?? existing.number ?? ""), String(body.responsible ?? existing.responsible ?? ""), body.issuedAt ?? existing.issued_at ?? null, body.expiresAt ?? existing.expires_at ?? null, String(body.notes ?? existing.notes ?? "")).run();
    const updated = await db(env).prepare("SELECT * FROM vc_documents WHERE id=?1").bind(segments[2]).first<Record<string, unknown>>();
    return json(cleanDocument(updated ?? existing));
  }
  if (segments[1] === "documents" && segments[2] && segments[3] === "download" && request.method === "GET") {
    allowed(a, "documents");
    const document = await db(env).prepare("SELECT * FROM vc_documents WHERE id=?1 AND company_id=?2").bind(segments[2], companyId).first<Record<string, unknown>>();
    if (!document || !documentVisible(a, document)) return error(404, "Documento não encontrado.");
    if (!storageConfigured(env)) return error(503, "O armazenamento de documentos ainda não está configurado.");
    const signed = await fetch(storageUrl(env, `object/sign/verdant-control-documents/${storageObjectPath(String(document.object_path))}`), { method: "POST", headers: { ...storageHeaders(env), "Content-Type": "application/json" }, body: JSON.stringify({ expiresIn: 60 }), signal: AbortSignal.timeout(10000) });
    if (!signed.ok) { await signed.text(); return error(502, "Não foi possível preparar o documento para visualização. Tente novamente."); }
    const signedBody = await signed.json() as { signedURL?: string }; if (!signedBody.signedURL) return error(502, "O armazenamento não devolveu um link de download.");
    return json({ url: signedBody.signedURL.startsWith("http") ? signedBody.signedURL : `${String(env.SUPABASE_URL).replace(/\/$/, "")}/storage/v1${signedBody.signedURL}` });
  }
  if (segments[1] === "documents" && segments[2] && segments[3] === "view" && request.method === "GET") {
    allowed(a, "documents");
    const document = await db(env).prepare("SELECT * FROM vc_documents WHERE id=?1 AND company_id=?2").bind(segments[2], companyId).first<Record<string, unknown>>();
    if (!document || !documentVisible(a, document)) return error(404, "Documento não encontrado.");
    if (!storageConfigured(env)) return error(503, "O armazenamento de documentos ainda não está configurado.");
    const file = await fetch(storageUrl(env, `object/authenticated/verdant-control-documents/${storageObjectPath(String(document.object_path))}`), { headers: storageHeaders(env), signal: AbortSignal.timeout(30000) });
    if (!file.ok) { await file.text(); return error(502, "Não foi possível obter o documento. Tente novamente."); }
    const bytes = await file.arrayBuffer();
    const filename = String(document.filename ?? "documento");
    if (String(document.content_type ?? "").toLowerCase().includes("pdf") || filename.toLowerCase().endsWith(".pdf")) {
      const signature = new TextDecoder().decode(bytes.slice(0, 5));
      if (signature !== "%PDF-") return error(502, `O armazenamento devolveu conteúdo inválido para PDF (${signature || "vazio"}).`);
    }
    const headers = new Headers({ "Cache-Control": "private, no-store", "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(String(document.filename ?? "documento"))}` });
    for (const name of ["content-type", "etag", "last-modified"]) {
      const value = file.headers.get(name);
      if (value) headers.set(name, value);
    }
    if (!headers.has("content-type")) headers.set("Content-Type", String(document.content_type ?? "application/octet-stream"));
    headers.set("Content-Length", String(bytes.byteLength));
    return new Response(bytes, { status: 200, headers });
  }
  if (segments[1] === "documents" && segments[2] && segments[3] === "validate" && request.method === "POST") {
    allowed(a, "documents", true);
    const existing = await db(env).prepare("SELECT * FROM vc_documents WHERE id=?1 AND company_id=?2").bind(segments[2], companyId).first<Record<string, unknown>>();
    if (!existing || !documentVisible(a, existing)) return error(404, "Documento não encontrado.");
    const body = asObject(await request.json()); const decision = String(body.decision ?? "");
    if (!["accept", "reject"].includes(decision)) return error(400, "Decisão de validação inválida.");
    const metadata = asObject(body.metadata); const analysis = parseJson(existing.analysis, null);
    await db(env).prepare("UPDATE vc_documents SET status=?3,error=?4,name=?5,category=?6,unit_id=?7,number=?8,responsible=?9,issued_at=?10,expires_at=?11,notes=?12,analysis=?13 WHERE id=?1 AND company_id=?2").bind(segments[2], companyId, decision === "accept" ? "Validado" : "Rejeitado", decision === "accept" ? null : "Validação rejeitada pelo usuário.", String(metadata.name ?? existing.name), String(metadata.category ?? existing.category), metadata.unitId ?? existing.unit_id ?? null, String(metadata.number ?? existing.number ?? ""), String(metadata.responsible ?? existing.responsible ?? ""), metadata.issuedAt ?? existing.issued_at ?? null, metadata.expiresAt ?? existing.expires_at ?? null, String(metadata.notes ?? existing.notes ?? ""), JSON.stringify(analysis)).run();
    const updated = await db(env).prepare("SELECT * FROM vc_documents WHERE id=?1").bind(segments[2]).first<Record<string, unknown>>(); return json(cleanDocument(updated ?? existing));
  }
  if (segments[1] === "uploads" && request.method === "POST") {
    allowed(a, "documents", true);
    if (!storageConfigured(env)) return error(503, "O armazenamento de documentos ainda não está disponível neste momento.");
    const body = asObject(await request.json()); const filename = String(body.filename ?? "").trim(); const size = Number(body.size ?? 0); const contentType = String(body.contentType ?? "application/octet-stream");
    if (!filename || !Number.isFinite(size) || size < 1 || size > 20971520) return error(400, "Arquivo inválido ou superior a 20 MB.");
    const uploadId = uploadToken(filename, size, contentType); return json({ uploadId, uploadUrl: new URL(`/api/control/${companyId}/uploads/${uploadId}`, request.url).toString() }, { status: 201 });
  }
  if (segments[1] === "uploads" && segments[2] && request.method === "PUT") {
    allowed(a, "documents", true);
    if (!storageConfigured(env)) return error(503, "O armazenamento de documentos ainda não está configurado.");
    if (!request.body) return error(400, "Arquivo vazio.");
    const objectPath = `companies/${companyId}/${segments[2]}`;
    console.info("document-storage-upload", { operation: "upload", objectPathGenerated: objectPath, objectPathSent: objectPath });
    const upload = await fetch(storageUrl(env, `object/verdant-control-documents/${storageObjectPath(objectPath)}`), { method: "POST", headers: storageHeaders(env, { "Content-Type": request.headers.get("content-type") ?? "application/octet-stream", "x-upsert": "false" }), body: request.body, signal: AbortSignal.timeout(30000) });
    console.info("document-storage-upload-result", { operation: "upload", objectPathSent: objectPath, status: upload.status });
    if (!upload.ok) return error(502, "Não foi possível enviar o documento. Tente novamente.");
    return new Response(null, { status: 204 });
  }
  if (segments[1] === "alerts" && request.method === "GET") {
    allowed(a, "alerts"); const result = await db(env).prepare("SELECT * FROM vc_alerts WHERE company_id=?1 ORDER BY created_at DESC").bind(companyId).all<Record<string, unknown>>(); return json(result.results.map(cleanAlert));
  }
  if (segments[1] === "alerts" && request.method === "POST") {
    allowed(a, "alerts", true); const body = asObject(await request.json()); const targetType = String(body.targetType ?? ""); const targetId = String(body.targetId ?? "");
    if (!["document", "record"].includes(targetType) || !targetId) return error(400, "Informe o item acompanhado.");
    const alertId = String(body.id ?? id()); const offsets = asArray(body.offsets).map(Number).filter((value) => Number.isInteger(value) && value >= 0); const recipients = asArray(body.recipients); const cc = asArray(body.cc);
    if (!offsets.length || !recipients.length) return error(400, "Informe prazos e pelo menos um destinatário.");
    await db(env).prepare("INSERT INTO vc_alerts(id,company_id,target_type,target_id,offsets,recipients,cc,frequency,responsible,subject,message,enabled,created_by) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13) ON CONFLICT(company_id,target_type,target_id) DO UPDATE SET offsets=excluded.offsets,recipients=excluded.recipients,cc=excluded.cc,frequency=excluded.frequency,responsible=excluded.responsible,subject=excluded.subject,message=excluded.message,enabled=excluded.enabled").bind(alertId, companyId, targetType, targetId, JSON.stringify(offsets), JSON.stringify(recipients), JSON.stringify(cc), String(body.frequency ?? "once"), String(body.responsible ?? ""), String(body.subject ?? ""), String(body.message ?? ""), body.enabled === false ? 0 : 1, a.id).run();
    const saved = await db(env).prepare("SELECT * FROM vc_alerts WHERE company_id=?1 AND target_type=?2 AND target_id=?3").bind(companyId, targetType, targetId).first<Record<string, unknown>>(); return json(cleanAlert(saved ?? { id: alertId, company_id: companyId, ...body }));
  }
  if (segments[1] === "alerts" && segments[2] && segments[3] === "test" && request.method === "POST") {
    allowed(a, "alerts", true); if (!env.RESEND_API_KEY) return error(503, "O envio de e-mail ainda não está configurado. Configure RESEND_API_KEY para testar alertas."); return json({ message: "Solicitação de teste enfileirada." }, { status: 202 });
  }
  if (segments[1] === "notifications" && request.method === "GET") {
    allowed(a, "alerts"); const notifications = await db(env).prepare("SELECT * FROM vc_notifications WHERE company_id=?1 ORDER BY created_at DESC LIMIT 200").bind(companyId).all<Record<string, unknown>>(); const output = [];
    for (const notification of notifications.results) { const attempts = await db(env).prepare("SELECT attempt_number,recipient,cc,status,provider_id,error,started_at,finished_at FROM vc_notification_attempts WHERE notification_id=?1 ORDER BY attempt_number").bind(notification.id).all<Record<string, unknown>>(); output.push(cleanNotification(notification, attempts.results)); } return json(output);
  }
  if (segments[1] === "integrations" && request.method === "GET") {
    allowed(a, "alerts"); const state = await db(env).prepare("SELECT last_run FROM vc_worker_state WHERE key='alerts' LIMIT 1").first<Record<string, unknown>>(); return json({ storage: storageConfigured(env), ai: false, email: Boolean(env.RESEND_API_KEY), sender: env.RESEND_FROM_EMAIL ?? "", workerLastRun: state?.last_run ?? null, notice: env.RESEND_API_KEY ? "O Resend está configurado para notificações." : "As regras podem ser configuradas, mas o envio de e-mail permanece bloqueado até RESEND_API_KEY ser configurada." });
  }
  return error(404, "Endpoint não encontrado.");
}

export async function apiFetch(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  try {
    if (url.pathname === "/api/healthz") return json({ status: "ok" });
    if (url.pathname === "/api/admin/storage-diagnostic" && request.method === "GET") return await storageDiagnostic(request, env);
    if (!url.pathname.startsWith("/api/control")) return error(404, "Endpoint não encontrado.");
    if (request.method !== "GET" && request.method !== "HEAD" && request.headers.get("Origin") && request.headers.get("Origin") !== url.origin) return error(403, "Origem não autorizada.");
    return await handleControl(request, env, url.pathname);
  } catch (cause) {
    const status = Number((cause as { status?: number }).status) || 500;
    return error(status, status >= 500 ? (cause instanceof Error ? cause.message : "Não foi possível concluir a operação.") : String((cause as Error).message));
  }
}
