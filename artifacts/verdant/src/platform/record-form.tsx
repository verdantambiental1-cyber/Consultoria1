import { useEffect, useState, type FormEvent } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Download, Loader2 } from "lucide-react";
import { customFetch, useCreateControlRecord, useListControlDocuments, useUpdateControlRecord, type ControlDocument, type ControlRecord, type RecordInput } from "@workspace/api-client-react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import { btnClass } from "@/components/site/primitives";
import { useToast } from "@/hooks/use-toast";
import { KINDS, statusLabel, toneFor, type FieldDef, type Kind } from "@/platform/modules";
import { errMsg, invalidateCompany, usePlatform } from "@/platform/context";
import { DocMulti, DocSelect, Field, FileName, NativeSelect, Pill, RecordMulti, RecordSelect, downloadBlob, fmtDate, fmtSize, inputCls } from "@/platform/ui";

type Data = Record<string, unknown>;
interface State { title: string; description: string; status: string; unitId: string; responsible: string; dueDate: string; parentId: string; documentId: string; relatedIds: string[]; data: Data }

const dmrQuarterNumber = (value: unknown) => ({ "1T": 1, "2T": 2, "3T": 3, "4T": 4 }[String(value)] ?? 1);
const dmrQuarterLabel = (quarter: number) => `${quarter}T`;
const dmrProfileLabel = (value: unknown) => ({ gerador: "Gerador", transportador: "Transportador", destinador: "Destinador" }[String(value)] ?? "Gerador");
function nextDmrDefaults(data: Data) {
  const currentQuarter = dmrQuarterNumber(data.quarter);
  const currentYear = Number(data.year) || new Date().getFullYear();
  const nextQuarter = currentQuarter === 4 ? 1 : currentQuarter + 1;
  const nextYear = currentQuarter === 4 ? currentYear + 1 : currentYear;
  const startMonth = (nextQuarter - 1) * 3 + 1;
  const endMonth = nextQuarter * 3;
  const periodStart = `${nextYear}-${String(startMonth).padStart(2, "0")}-01`;
  const periodEnd = new Date(Date.UTC(nextYear, endMonth, 0)).toISOString().slice(0, 10);
  const deadlineMonth = endMonth === 12 ? 1 : endMonth + 1;
  const deadlineYear = endMonth === 12 ? nextYear + 1 : nextYear;
  const dueDate = new Date(Date.UTC(deadlineYear, deadlineMonth, 0)).toISOString().slice(0, 10);
  const quarter = dmrQuarterLabel(nextQuarter);
  const profile = String(data.profile || "gerador");
  return {
    title: `DMR ${quarter} de ${nextYear} — ${dmrProfileLabel(profile)}`,
    status: "nao_iniciada",
    dueDate,
    data: { system: data.system || "SINIR", profile, quarter, year: nextYear, periodStart, periodEnd, measureUnit: data.measureUnit || "kg", noMovement: false, humanReviewed: false },
  };
}

const fromRecord = (r: ControlRecord | null | undefined, kind: Kind, unitId: string | null): State => ({
  title: r?.title ?? "", description: r?.description ?? "", status: r?.status ?? KINDS[kind].statuses[0]?.value ?? "",
  unitId: r?.unitId ?? unitId ?? "", responsible: r?.responsible ?? "", dueDate: r?.dueDate?.slice(0, 10) ?? "",
  parentId: r?.parentId ?? "", documentId: r?.documentId ?? "", relatedIds: r?.relatedIds ?? [], data: { ...(r?.data ?? {}) },
});

function DataField({ f, data, set }: { f: FieldDef; data: Data; set: (k: string, v: unknown) => void }) {
  const id = `f-${f.key}`;
  const v = data[f.key];
  const str = v === undefined || v === null ? "" : String(v);
  if (f.showIf && !f.showIf(data)) return null;
  let input;
  switch (f.type) {
    case "textarea": input = <textarea id={id} value={str} onChange={(e) => set(f.key, e.target.value)} rows={3} className={`${inputCls} h-auto py-2`} />; break;
    case "number": input = <input id={id} type="number" step="any" value={str} onChange={(e) => set(f.key, e.target.value === "" ? null : Number(e.target.value))} className={inputCls} />; break;
    case "date": input = <input id={id} type="date" value={str.slice(0, 10)} onChange={(e) => set(f.key, e.target.value || null)} className={inputCls} />; break;
    case "select": input = <NativeSelect id={id} value={str} onChange={(x) => set(f.key, x)} options={f.options ?? []} />; break;
    case "record": input = <RecordSelect id={id} kinds={f.kinds ?? []} value={str} onChange={(x) => set(f.key, x || null)} />; break;
    case "records": input = <RecordMulti label={f.label} kinds={f.kinds ?? []} value={Array.isArray(v) ? (v as string[]) : []} onChange={(x) => set(f.key, x)} />; break;
    case "documents": input = <DocMulti label={f.label} value={Array.isArray(v) ? (v as string[]) : []} onChange={(x) => set(f.key, x)} />; break;
    case "boolean": return <label className="flex items-center gap-3 rounded-lg border border-[#194D36]/10 bg-[#F5F9F6] px-3 py-2.5 sm:col-span-2"><Switch checked={v === true} onCheckedChange={(c) => set(f.key, c)} data-testid={`switch-${f.key}`} /><span className="text-[13px] font-medium text-[#194D36]">{f.label}</span></label>;
    default: input = <input id={id} value={str} onChange={(e) => set(f.key, e.target.value)} className={inputCls} data-testid={`input-${f.key}`} />;
  }
  return <Field label={f.label} hint={f.hint} full={f.full} htmlFor={id}>{input}</Field>;
}

export function RecordDialog({ kind, record, open, onOpenChange, defaults }: { kind: Kind; record?: ControlRecord | null; open: boolean; onOpenChange: (o: boolean) => void; defaults?: Partial<State> }) {
  const def = KINDS[kind];
  const { companyId, unitId, units } = usePlatform();
  const documents = useListControlDocuments(companyId).data ?? [];
  const qc = useQueryClient();
  const { toast } = useToast();
  const [s, setS] = useState<State>(() => fromRecord(record, kind, unitId));
  const [err, setErr] = useState<string | null>(null);
  const create = useCreateControlRecord();
  const update = useUpdateControlRecord();
  const busy = create.isPending || update.isPending;

  useEffect(() => { if (open) { setS({ ...fromRecord(record, kind, unitId), ...(record ? {} : defaults) }); setErr(null); } }, [open, record?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const set = <K extends keyof State>(k: K, v: State[K]) => setS((p) => ({ ...p, [k]: v }));
  const setData = (k: string, v: unknown) => setS((p) => ({ ...p, data: { ...p.data, [k]: v } }));
  const applyDocument = (documentId: string) => {
    const selected = documents.find((document) => document.id === documentId);
    setS((previous) => {
      if (!selected) return { ...previous, documentId };
      const data = { ...previous.data };
      const hasField = (key: string) => def.fields.some((field) => field.key === key);
      const documentNumber = selected.number || "";
      if (documentNumber && hasField("number")) data.number = documentNumber;
      else if (documentNumber && hasField("reference")) data.reference = documentNumber;
      else if (documentNumber && hasField("registration")) data.registration = documentNumber;
      if (selected.issuedAt && hasField("issuedAt")) data.issuedAt = selected.issuedAt;
      return {
        ...previous,
        documentId,
        title: selected.name || previous.title,
        responsible: selected.responsible || previous.responsible,
        unitId: selected.unitId || previous.unitId,
        dueDate: selected.expiresAt || previous.dueDate,
        data,
      };
    });
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (s.title.trim().length < 2) { setErr(`Informe ${def.titleLabel.toLowerCase()} (mínimo 2 caracteres).`); return; }
    const payload: RecordInput = {
      kind, title: s.title.trim(), description: s.description, status: s.status, unitId: kind === "unit" ? null : s.unitId || null,
      responsible: s.responsible, dueDate: s.dueDate || null, parentId: s.parentId || null, documentId: s.documentId || null,
      relatedIds: s.relatedIds, data: s.data,
    };
    const done = { onSuccess: () => { invalidateCompany(qc, companyId); if (kind === "dmr" && !record) { const next = nextDmrDefaults(s.data); setS({ ...fromRecord(null, kind, unitId), title: next.title, status: next.status, dueDate: next.dueDate, data: next.data }); setErr(null); toast({ title: "DMR cadastrada", description: "A próxima DMR já foi preparada com o período e o prazo corretos." }); } else { toast({ title: record ? `${def.label} atualizado(a)` : `${def.label} cadastrado(a)` }); onOpenChange(false); } }, onError: (x: unknown) => setErr(errMsg(x)) };
    if (record) update.mutate({ companyId, id: record.id, data: payload }, done); else create.mutate({ companyId, data: payload }, done);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-2xl rounded-2xl border-[#194D36]/10 bg-white">
        <DialogHeader><p className="eyebrow">{record ? "Editar" : "Novo cadastro"}</p><DialogTitle className="text-[22px] font-bold text-[#194D36]">{def.label}</DialogTitle><DialogDescription className="text-[#58645D]">Campos com informações legais críticas devem ser conferidos com o documento original.</DialogDescription></DialogHeader>
        <form onSubmit={submit} className="grid gap-4 sm:grid-cols-2" noValidate>
          <Field label={def.titleLabel} hint={def.titleHint} full htmlFor="f-title"><input id="f-title" value={s.title} onChange={(e) => set("title", e.target.value)} className={inputCls} maxLength={300} required data-testid="input-title" /></Field>
          <Field label="Status" htmlFor="f-status"><NativeSelect id="f-status" value={s.status} onChange={(v) => set("status", v)} options={def.statuses} testId="select-status" /></Field>
          {kind !== "unit" && <Field label="Unidade" htmlFor="f-unit"><NativeSelect id="f-unit" value={s.unitId} onChange={(v) => set("unitId", v)} options={units.map((u) => ({ value: u.id, label: u.title }))} placeholder={units.length ? "Empresa (todas)" : "Nenhuma unidade cadastrada"} /></Field>}
          <Field label="Responsável" htmlFor="f-resp"><input id="f-resp" value={s.responsible} onChange={(e) => set("responsible", e.target.value)} className={inputCls} placeholder="Nome ou e-mail" maxLength={200} /></Field>
          {def.dueLabel && <Field label={def.dueLabel} htmlFor="f-due"><input id="f-due" type="date" value={s.dueDate} onChange={(e) => set("dueDate", e.target.value)} className={inputCls} data-testid="input-due" /></Field>}
          {def.parent && <Field label={def.parent.label} htmlFor="f-parent"><RecordSelect id="f-parent" kinds={def.parent.kinds} value={s.parentId} onChange={(v) => set("parentId", v)} exclude={record?.id} /></Field>}
          {def.documentLabel && <Field label={def.documentLabel} htmlFor="f-doc" hint="Ao selecionar, nome, unidade, responsável, validade e dados compatíveis serão preenchidos automaticamente. Pode ajustá-los depois."><DocSelect id="f-doc" value={s.documentId} onChange={applyDocument} /></Field>}
          {def.related && <Field label={def.related.label} hint={def.related.hint} full><RecordMulti label={def.related.label} kinds={def.related.kinds} value={s.relatedIds} onChange={(v) => set("relatedIds", v)} /></Field>}
          {def.fields.map((f) => <DataField key={f.key} f={f} data={s.data} set={setData} />)}
          <Field label={def.descriptionLabel ?? "Descrição / observações"} full htmlFor="f-desc"><textarea id="f-desc" value={s.description} onChange={(e) => set("description", e.target.value)} rows={def.descriptionLabel ? 5 : 3} className={`${inputCls} h-auto py-2`} /></Field>
          {err && <p role="alert" className="sm:col-span-2 rounded-lg bg-[#FBE7E4] px-3 py-2 text-[13px] text-[#7E2A22]">{err}</p>}
          <div className="sm:col-span-2 flex justify-end gap-2 pt-1">
            <button type="button" onClick={() => onOpenChange(false)} className={btnClass("outline", "py-2.5 px-5")}>Cancelar</button>
            <button type="submit" disabled={busy} className={btnClass("primary", "py-2.5 px-5 disabled:opacity-60")} data-testid="button-save-record">{busy && <Loader2 className="h-4 w-4 animate-spin" />}{record ? "Salvar alterações" : "Cadastrar"}</button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function reportValue(f: FieldDef, value: unknown) {
  if (value === undefined || value === null || value === "" || (Array.isArray(value) && value.length === 0)) return "—";
  if (f.type === "boolean") return value === true ? "Sim" : "Não";
  if (f.type === "date") return fmtDate(String(value));
  if (f.type === "select") return f.options?.find((option) => option.value === String(value))?.label ?? String(value);
  if (Array.isArray(value)) return value.map(String).join(", ");
  return String(value);
}

function LinkedDocumentDownload({ companyId, document }: { companyId: string; document: ControlDocument }) {
  const [busy, setBusy] = useState(false);
  const { toast } = useToast();
  const download = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const blob = await customFetch<Blob>(`/api/control/${encodeURIComponent(companyId)}/documents/${encodeURIComponent(document.id)}/view`, { method: "GET", responseType: "blob" });
      if (!(blob instanceof Blob) || !blob.size) throw new Error("O documento está vazio ou indisponível.");
      downloadBlob(blob, document.filename || document.name || "documento");
    } catch (cause) {
      toast({ title: "Falha ao baixar documento", description: errMsg(cause), variant: "destructive" });
    } finally { setBusy(false); }
  };
  return <button type="button" onClick={() => void download()} disabled={busy} className={btnClass("outline", "shrink-0 py-1.5 px-3 text-[12px] disabled:opacity-60")} data-testid={`button-download-linked-${document.id}`}><Download className="h-3.5 w-3.5" />{busy ? "Baixando..." : "Baixar"}</button>;
}

export function RecordReportDialog({ kind, record, open, onOpenChange, unitName, parentTitle }: { kind: Kind; record?: ControlRecord | null; open: boolean; onOpenChange: (o: boolean) => void; unitName?: string; parentTitle?: string }) {
  const def = KINDS[kind];
  const { companyId } = usePlatform();
  const documents = useListControlDocuments(companyId).data ?? [];
  if (!record) return null;
  const data = record.data ?? {};
  const fields = def.fields.filter((field) => !field.showIf || field.showIf(data));
  const linkedIds = new Set<string>();
  if (record.documentId) linkedIds.add(record.documentId);
  def.fields.filter((field) => field.type === "documents").forEach((field) => {
    const values = data[field.key];
    if (Array.isArray(values)) values.forEach((value) => typeof value === "string" && linkedIds.add(value));
  });
  const linkedDocuments = documents.filter((document) => linkedIds.has(document.id));
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[92dvh] overflow-y-auto rounded-2xl border-[#194D36]/10 bg-white sm:max-w-3xl">
        <DialogHeader className="border-b border-[#194D36]/8 pb-4 pr-8">
          <p className="eyebrow">Relatório de {def.label.toLowerCase()}</p>
          <DialogTitle className="text-[24px] font-bold text-[#194D36]">{record.title}</DialogTitle>
          <DialogDescription className="text-[#58645D]">Visualização de leitura. Para alterar os dados, utilize a opção Editar.</DialogDescription>
        </DialogHeader>

        <div className="space-y-5">
          <section className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4" aria-label="Resumo do registro">
            <div className="rounded-xl bg-[#F5F9F6] p-3.5"><p className="eyebrow">Status</p><Pill tone={toneFor(record.status)}>{statusLabel(kind, record.status)}</Pill></div>
            <div className="rounded-xl bg-[#F5F9F6] p-3.5"><p className="eyebrow">Unidade</p><p className="mt-1 text-[13px] font-semibold text-[#194D36]">{unitName || "Empresa"}</p></div>
            <div className="rounded-xl bg-[#F5F9F6] p-3.5"><p className="eyebrow">Responsável</p><p className="mt-1 text-[13px] font-semibold text-[#194D36]">{record.responsible || "—"}</p></div>
            <div className="rounded-xl bg-[#F5F9F6] p-3.5"><p className="eyebrow">{def.dueLabel || "Prazo"}</p><p className="mt-1 font-mono text-[13px] font-semibold text-[#194D36]">{record.dueDate ? fmtDate(record.dueDate) : "—"}</p></div>
          </section>

          {(parentTitle || record.description) && <section className="space-y-3 rounded-xl border border-[#194D36]/10 p-4">
            {parentTitle && <div><p className="eyebrow">{def.parent?.label || "Origem vinculada"}</p><p className="mt-1 text-[13.5px] font-semibold text-[#194D36]">{parentTitle}</p></div>}
            {record.description && <div><p className="eyebrow">{def.descriptionLabel ?? "Descrição / observações"}</p><p className="mt-1 whitespace-pre-wrap text-[13.5px] leading-relaxed text-[#58645D]">{record.description}</p></div>}
          </section>}

          {linkedDocuments.length > 0 && <section className="space-y-3"><h3 className="text-[14px] font-bold text-[#194D36]">Documentos vinculados</h3><div className="space-y-2">
            {linkedDocuments.map((document) => <div key={document.id} className="flex min-w-0 items-center justify-between gap-3 rounded-xl border border-[#194D36]/10 bg-[#F5F9F6]/60 p-3"><div className="min-w-0"><FileName name={document.filename || document.name} className="font-semibold text-[#194D36]" /><p className="mt-0.5 truncate font-mono text-[11px] text-[#58645D]">{document.name} · {fmtSize(document.size)}</p></div><LinkedDocumentDownload companyId={companyId} document={document} /></div>)}
          </div></section>}

          {fields.length > 0 && <section><h3 className="mb-3 text-[14px] font-bold text-[#194D36]">Informações do {def.label.toLowerCase()}</h3><dl className="grid gap-x-5 gap-y-4 sm:grid-cols-2">
            {fields.map((field) => <div key={field.key} className="min-w-0 border-b border-[#194D36]/8 pb-3"><dt className="eyebrow">{field.label}</dt><dd className="mt-1 break-words text-[13.5px] leading-relaxed text-[#194D36]">{reportValue(field, data[field.key])}</dd></div>)}
          </dl></section>}
        </div>
      </DialogContent>
    </Dialog>
  );
}
