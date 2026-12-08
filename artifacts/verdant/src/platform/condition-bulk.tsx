import { useRef, useState } from "react";
import * as XLSX from "xlsx";
import { Download, FileSpreadsheet, Upload } from "lucide-react";
import { useCreateControlRecord, useListControlDocuments, useUpdateControlRecord, type ControlRecord, type RecordInput } from "@workspace/api-client-react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { btnClass } from "@/components/site/primitives";
import { useToast } from "@/hooks/use-toast";
import { KINDS } from "@/platform/modules";
import { errMsg, invalidateCompany, usePlatform } from "@/platform/context";
import { Pill, fmtDate } from "@/platform/ui";
import { useRecords } from "@/platform/record-module";
import { useQueryClient } from "@tanstack/react-query";

const HEADERS = [
  "ID",
  "Resumo da exigência",
  "Texto integral",
  "Status",
  "Prazo",
  "Responsável",
  "Unidade (ID)",
  "Unidade (nome)",
  "Licença vinculada (ID)",
  "Licença vinculada (nome)",
  "Documento de origem (ID)",
  "Número / identificação",
  "Data de referência",
  "Página no documento",
  "Periodicidade",
  "Periodicidade personalizada",
  "Periodicidade confirmada",
  "Evidências necessárias",
  "Evidências documentais (IDs)",
  "Histórico de cumprimento",
  "Monitoramentos vinculados (IDs)",
  "Monitoramentos vinculados (nomes)",
];

type Row = Record<string, unknown>;
type PreviewRow = { line: number; input?: RecordInput; existing?: ControlRecord; error?: string; summary: string };

const normalize = (value: unknown) => String(value ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim().toLowerCase();
const get = (row: Row, ...keys: string[]) => {
  const entries = Object.entries(row);
  const wanted = keys.map(normalize);
  const found = entries.find(([key]) => wanted.includes(normalize(key)));
  return found?.[1];
};
const stringValue = (row: Row, ...keys: string[]) => String(get(row, ...keys) ?? "").trim();
const splitValues = (value: unknown) => String(value ?? "").split(/[;,\n]/).map((item) => item.trim()).filter(Boolean);

function parseDate(value: unknown) {
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value.toISOString().slice(0, 10);
  if (typeof value === "number") {
    const parsed = XLSX.SSF.parse_date_code(value);
    if (parsed) return `${parsed.y}-${String(parsed.m).padStart(2, "0")}-${String(parsed.d).padStart(2, "0")}`;
  }
  const text = String(value ?? "").trim();
  if (!text) return "";
  const iso = text.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (iso) return `${iso[1]}-${iso[2].padStart(2, "0")}-${iso[3].padStart(2, "0")}`;
  const br = text.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})/);
  return br ? `${br[3]}-${br[2].padStart(2, "0")}-${br[1].padStart(2, "0")}` : "";
}

function boolValue(value: unknown) {
  const text = normalize(value);
  return text === "sim" || text === "true" || text === "1" || text === "yes";
}

function resolveOne<T extends { id: string; title: string }>(value: unknown, records: T[]) {
  const text = String(value ?? "").trim();
  if (!text) return undefined;
  return records.find((record) => record.id === text || normalize(record.title) === normalize(text));
}

function matchStatus(value: unknown) {
  const statuses = KINDS.condition.statuses.filter((status) => status.value !== "archived");
  const text = normalize(value);
  return statuses.find((status) => normalize(status.value) === text || normalize(status.label) === text)?.value ?? (text ? undefined : "pendente");
}

function makeInput(row: Row, existing: ControlRecord | undefined, units: { id: string; title: string }[], licenses: ControlRecord[], monitorings: ControlRecord[], documents: { id: string; name: string; filename: string }[], defaultUnitId: string | null): { input?: RecordInput; error?: string } {
  const title = stringValue(row, "Resumo da exigência", "Título", "Nome");
  if (!title) return { error: "Resumo da exigência não informado." };
  const status = matchStatus(get(row, "Status"));
  if (!status) return { error: `Status não reconhecido: ${stringValue(row, "Status")}.` };
  const unitValue = stringValue(row, "Unidade (ID)", "Unidade");
  const unit = resolveOne(unitValue, units);
  const unitId = unit?.id ?? (unitValue ? undefined : defaultUnitId);
  if (unitValue && !unit) return { error: `Unidade não encontrada: ${unitValue}.` };
  const licenseValue = stringValue(row, "Licença vinculada (ID)", "Licença vinculada (nome)", "Licença vinculada");
  const license = resolveOne(licenseValue, licenses);
  if (licenseValue && !license) return { error: `Licença não encontrada: ${licenseValue}.` };
  const documentValue = stringValue(row, "Documento de origem (ID)", "Documento de origem (nome)", "Documento de origem");
  const document = documents.find((item) => item.id === documentValue || normalize(item.name) === normalize(documentValue) || normalize(item.filename) === normalize(documentValue));
  if (documentValue && !document) return { error: `Documento não encontrado: ${documentValue}.` };
  const monitoringValues = splitValues(get(row, "Monitoramentos vinculados (IDs)", "Monitoramentos vinculados (nomes)", "Monitoramentos vinculados"));
  const monitoringsFound = monitoringValues.flatMap((item) => resolveOne(item, monitorings) ?? []);
  if (monitoringValues.length !== monitoringsFound.length) return { error: "Um ou mais monitoramentos vinculados não foram encontrados." };
  const existingData = existing?.data ?? {};
  const evidenceIds = splitValues(get(row, "Evidências documentais (IDs)", "Evidências necessárias (IDs)"));
  const input: RecordInput = {
    kind: "condition",
    title,
    description: stringValue(row, "Texto integral", "Descrição"),
    status,
    unitId: unitId ?? null,
    responsible: stringValue(row, "Responsável"),
    dueDate: parseDate(get(row, "Prazo")) || null,
    parentId: license?.id ?? null,
    documentId: document?.id ?? null,
    relatedIds: monitoringsFound.map((monitoring) => monitoring.id),
    data: {
      ...existingData,
      reference: stringValue(row, "Número / identificação"),
      referenceDate: parseDate(get(row, "Data de referência")) || null,
      sourcePage: Number(get(row, "Página no documento")) || null,
      frequency: stringValue(row, "Periodicidade") || "unica",
      frequencyCustom: stringValue(row, "Periodicidade personalizada"),
      frequencyConfirmed: boolValue(get(row, "Periodicidade confirmada")),
      evidenceRequired: stringValue(row, "Evidências necessárias"),
      evidenceDocumentIds: evidenceIds,
      history: stringValue(row, "Histórico de cumprimento"),
    },
  };
  return { input };
}

function exportRows(records: ControlRecord[], licenses: ControlRecord[], monitorings: ControlRecord[], units: { id: string; title: string }[]) {
  return records.map((record) => {
    const license = licenses.find((item) => item.id === record.parentId);
    const linkedMonitorings = monitorings.filter((item) => record.relatedIds?.includes(item.id));
    const unit = units.find((item) => item.id === record.unitId);
    return {
      ID: record.id,
      "Resumo da exigência": record.title,
      "Texto integral": record.description,
      Status: KINDS.condition.statuses.find((status) => status.value === record.status)?.label ?? record.status,
      Prazo: record.dueDate ? fmtDate(record.dueDate) : "",
      Responsável: record.responsible,
      "Unidade (ID)": record.unitId ?? "",
      "Unidade (nome)": unit?.title ?? "",
      "Licença vinculada (ID)": record.parentId ?? "",
      "Licença vinculada (nome)": license?.title ?? "",
      "Documento de origem (ID)": record.documentId ?? "",
      "Número / identificação": String(record.data?.reference ?? ""),
      "Data de referência": record.data?.referenceDate ? fmtDate(String(record.data.referenceDate)) : "",
      "Página no documento": record.data?.sourcePage ?? "",
      Periodicidade: String(record.data?.frequency ?? ""),
      "Periodicidade personalizada": String(record.data?.frequencyCustom ?? ""),
      "Periodicidade confirmada": record.data?.frequencyConfirmed ? "Sim" : "Não",
      "Evidências necessárias": String(record.data?.evidenceRequired ?? ""),
      "Histórico de cumprimento": String(record.data?.history ?? ""),
      "Monitoramentos vinculados (IDs)": linkedMonitorings.map((item) => item.id).join("; "),
      "Monitoramentos vinculados (nomes)": linkedMonitorings.map((item) => item.title).join("; "),
    };
  });
}

function downloadWorkbook(rows: Row[], filename: string) {
  const worksheet = XLSX.utils.json_to_sheet(rows, { header: HEADERS });
  worksheet["!cols"] = HEADERS.map((header) => ({ wch: Math.min(42, Math.max(16, header.length + 2)) }));
  const instructions = XLSX.utils.aoa_to_sheet([
    ["VERDANT CONTROL — Importação de condicionantes"],
    ["Preencha uma linha por condicionante. Deixe ID vazio para criar uma nova; use um ID existente para actualizar."],
    ["Pode usar o ID ou o nome exacto da licença, documento e monitoramento. Separe vários monitoramentos por ponto e vírgula."],
    ["As datas aceites são AAAA-MM-DD ou DD/MM/AAAA. O sistema mostra uma pré-visualização antes de importar."],
  ]);
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, worksheet, "Condicionantes");
  XLSX.utils.book_append_sheet(workbook, instructions, "Instruções");
  XLSX.writeFile(workbook, filename);
}

export function ConditionBulkTools() {
  const inputRef = useRef<HTMLInputElement>(null);
  const { companyId, unitId, units } = usePlatform();
  const qc = useQueryClient();
  const { toast } = useToast();
  const conditionsQuery = useRecords("condition", false);
  const licensesQuery = useRecords("license", false);
  const monitoringQuery = useRecords("monitoring", false);
  const documents = useListControlDocuments(companyId).data ?? [];
  const create = useCreateControlRecord();
  const update = useUpdateControlRecord();
  const [preview, setPreview] = useState<PreviewRow[] | null>(null);
  const [busy, setBusy] = useState(false);
  const conditions = conditionsQuery.data ?? [];
  const licenses = licensesQuery.data ?? [];
  const monitorings = monitoringQuery.data ?? [];

  const model = () => downloadWorkbook([], "modelo-condicionantes.xlsx");
  const exportCurrent = () => downloadWorkbook(exportRows(conditions, licenses, monitorings, units), "condicionantes.xlsx");

  const readFile = async (file: File) => {
    try {
      const workbook = XLSX.read(await file.arrayBuffer(), { type: "array", cellDates: true });
      const sheet = workbook.Sheets[workbook.SheetNames[0]];
      const rows = XLSX.utils.sheet_to_json<Row>(sheet, { defval: "" });
      if (!rows.length) throw new Error("A primeira folha não contém linhas para importar.");
      const next = rows.map((row, index) => {
        const id = stringValue(row, "ID");
        const existing = id ? conditions.find((condition) => condition.id === id) : undefined;
        if (id && !existing) return { line: index + 2, summary: stringValue(row, "Resumo da exigência", "Título"), error: `ID não encontrado: ${id}.` };
        const result = makeInput(row, existing, units, licenses, monitorings, documents, unitId);
        return { line: index + 2, summary: stringValue(row, "Resumo da exigência", "Título"), existing, ...result };
      });
      setPreview(next);
    } catch (cause) {
      toast({ title: "Não foi possível ler o Excel", description: errMsg(cause), variant: "destructive" });
    } finally {
      if (inputRef.current) inputRef.current.value = "";
    }
  };

  const importRows = async () => {
    if (!preview || preview.some((row) => row.error || !row.input)) return;
    setBusy(true);
    let imported = 0;
    try {
      for (const row of preview) {
        if (!row.input) continue;
        if (row.existing) await update.mutateAsync({ companyId, id: row.existing.id, data: row.input });
        else await create.mutateAsync({ companyId, data: row.input });
        imported += 1;
      }
      invalidateCompany(qc, companyId);
      toast({ title: "Importação concluída", description: `${imported} condicionante(s) criada(s) ou actualizada(s).` });
      setPreview(null);
    } catch (cause) {
      toast({ title: "Importação interrompida", description: `${imported} linha(s) processada(s). ${errMsg(cause)}`, variant: "destructive" });
    } finally { setBusy(false); }
  };

  const valid = preview?.filter((row) => !row.error && row.input).length ?? 0;
  const invalid = preview?.filter((row) => row.error).length ?? 0;
  return <>
    <div className="flex flex-wrap gap-2">
      <button type="button" onClick={model} className={btnClass("outline", "py-2 px-3 text-[12.5px]")}><FileSpreadsheet className="h-4 w-4" />Baixar modelo Excel</button>
      <button type="button" onClick={exportCurrent} className={btnClass("outline", "py-2 px-3 text-[12.5px]")}><Download className="h-4 w-4" />Exportar condicionantes</button>
      <button type="button" onClick={() => inputRef.current?.click()} className={btnClass("primary", "py-2 px-3 text-[12.5px]")}><Upload className="h-4 w-4" />Importar Excel</button>
      <input ref={inputRef} type="file" accept=".xlsx,.xls,.csv" className="hidden" onChange={(event) => { const file = event.target.files?.[0]; if (file) void readFile(file); }} />
    </div>
    <Dialog open={!!preview} onOpenChange={(open) => !busy && !open && setPreview(null)}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto rounded-2xl border-[#194D36]/10 bg-white sm:max-w-3xl">
        <DialogHeader><DialogTitle className="text-[#194D36]">Pré-visualizar importação</DialogTitle><DialogDescription>Confira as linhas antes de criar ou actualizar condicionantes. Linhas com erro não podem ser importadas.</DialogDescription></DialogHeader>
        <div className="space-y-3"><div className="flex gap-2"><Pill tone="ok">{valid} válidas</Pill>{invalid > 0 && <Pill tone="bad">{invalid} com erro</Pill>}</div>
          <div className="max-h-80 space-y-2 overflow-y-auto">{preview?.map((row) => <div key={row.line} className={`rounded-lg border p-3 text-[12.5px] ${row.error ? "border-[#B8463B]/30 bg-[#FBE7E4]" : "border-[#194D36]/10 bg-[#F5F9F6]"}`}><p className="font-semibold">Linha {row.line}: {row.summary || "sem resumo"}</p>{row.error && <p className="mt-1 text-[#A2332A]">{row.error}</p>}{!row.error && <p className="mt-1 text-[#58645D]">{row.existing ? "Actualizar condicionante existente" : "Criar nova condicionante"}</p>}</div>)}</div>
          <div className="flex justify-end gap-2"><button type="button" disabled={busy} onClick={() => setPreview(null)} className={btnClass("outline", "py-2.5 px-5")}>Cancelar</button><button type="button" disabled={busy || invalid > 0 || valid === 0} onClick={() => void importRows()} className={btnClass("primary", "py-2.5 px-5 disabled:opacity-60")}>{busy ? "A importar..." : "Confirmar importação"}</button></div>
        </div>
      </DialogContent>
    </Dialog>
  </>;
}
