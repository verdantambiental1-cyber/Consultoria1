import { useMemo } from "react";
import { Activity, AlertTriangle, ArrowRight, CalendarClock, CheckCircle2, CircleAlert, FileText, Gauge, ListChecks, RefreshCw, ShieldCheck } from "lucide-react";
import { Link } from "wouter";
import type { ControlRecord } from "@workspace/api-client-react";
import { useListControlDocuments } from "@workspace/api-client-react";
import { usePlatform } from "@/platform/context";
import { StatStrip, useRecords } from "@/platform/record-module";
import { KINDS, statusLabel, toneFor, type Kind } from "@/platform/modules";
import { daysUntil, DueChip, ErrorState, fmtDate, PageHeader, Panel, Pill, SkeletonRows } from "@/platform/ui";
import { cn } from "@/lib/utils";

const live = (record: ControlRecord) => record.status !== "archived";
const recordStatus = (record: ControlRecord) => record.status ?? "";
const isOverdue = (record: ControlRecord) => (daysUntil(record.dueDate) ?? 0) < 0 || /vencid|atrasad|irregular|nao_conforme/.test(recordStatus(record));
const isDueSoon = (record: ControlRecord, limit = 30) => {
  const days = daysUntil(record.dueDate);
  return days !== null && days >= 0 && days <= limit;
};
const dateIsDueSoon = (date?: string | null, limit = 30) => {
  const days = daysUntil(date);
  return days !== null && days >= 0 && days <= limit;
};
const kindPath: Partial<Record<Kind, string>> = {
  license: "/controle/licencas",
  condition: "/controle/condicionantes",
  monitoring: "/controle/monitoramentos",
  obligation: "/controle/obrigacoes",
  dmr: "/controle/residuos",
  task: "/controle/planos",
  action: "/controle/planos",
  audit: "/controle/auditorias",
};
const kindNames: Partial<Record<Kind, string>> = { license: "Licença", condition: "Condicionante", monitoring: "Monitoramento", obligation: "Obrigação", dmr: "DMR", task: "Tarefa", action: "Ação", audit: "Auditoria" };
type DeadlineItem = { id: string; title: string; label: string; status: string; dueDate?: string | null; href: string; bad: boolean };

function DeadlineRow({ item }: { item: DeadlineItem }) {
  return (
    <Link href={item.href} className="flex items-center gap-3 rounded-xl px-3 py-3 transition hover:bg-[#F5F9F6]">
      <span className={cn("grid h-9 w-9 shrink-0 place-items-center rounded-xl", item.bad ? "bg-[#FBE7E4] text-[#A2332A]" : "bg-[#FBF1DD] text-[#8A5A0B]")}>
        {item.bad ? <AlertTriangle className="h-4 w-4" /> : <CalendarClock className="h-4 w-4" />}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[13px] font-semibold text-[#194D36]">{item.title}</span>
        <span className="text-[11.5px] text-[#58645D]">{item.label} · {item.status}</span>
      </span>
      <DueChip date={item.dueDate} />
    </Link>
  );
}

function StatusBars({ title, kind, records }: { title: string; kind: Kind; records: ControlRecord[] }) {
  const counts = useMemo(() => {
    const map = new Map<string, number>();
    records.filter(live).forEach((record) => { const status = recordStatus(record); map.set(status, (map.get(status) ?? 0) + 1); });
    return [...map.entries()].sort((a, b) => b[1] - a[1]);
  }, [records]);
  const total = counts.reduce((sum, [, value]) => sum + value, 0);
  return (
    <Panel title={title} action={<Link href={kindPath[kind] ?? "/controle"} className="inline-flex items-center gap-1 text-[12px] font-semibold text-[#39845B] hover:text-[#194D36]">Ver todos <ArrowRight className="h-3.5 w-3.5" /></Link>}>
      <div className="space-y-3 p-5">
        {counts.length ? counts.map(([status, count]) => (
          <div key={status}>
            <div className="mb-1 flex items-center justify-between gap-3 text-[12px]"><span className="flex items-center gap-2"><Pill tone={toneFor(status)}>{statusLabel(kind, status)}</Pill></span><span className="font-mono text-[#58645D]">{count}</span></div>
            <div className="h-1.5 overflow-hidden rounded-full bg-[#F5F9F6]"><div className={cn("h-full rounded-full", toneFor(status) === "bad" ? "bg-[#B8463B]" : toneFor(status) === "warn" ? "bg-[#C98A1B]" : toneFor(status) === "ok" ? "bg-[#39845B]" : "bg-[#7A9A89]")} style={{ width: `${Math.max(5, (count / total) * 100)}%` }} /></div>
          </div>
        )) : <p className="text-[13px] text-[#58645D]">Ainda não existem registros deste tipo.</p>}
      </div>
    </Panel>
  );
}

export default function DashboardPage() {
  const { company, unitId } = usePlatform();
  const recordsQuery = useRecords(undefined, true);
  const documentsQuery = useListControlDocuments(company.id);
  const records = recordsQuery.data ?? [];
  const active = useMemo(() => records.filter(live), [records]);
  const licenses = useMemo(() => active.filter((record) => record.kind === "license"), [active]);
  const conditions = useMemo(() => active.filter((record) => record.kind === "condition"), [active]);
  const monitorings = useMemo(() => active.filter((record) => record.kind === "monitoring"), [active]);
  const documents = useMemo(() => {
    const all = (documentsQuery.data ?? []).filter((document) => !unitId || document.unitId === unitId);
    const superseded = new Set(all.map((document) => document.previousId).filter(Boolean));
    return all.filter((document) => !superseded.has(document.id));
  }, [documentsQuery.data, unitId]);
  const documentDeadlines = useMemo(() => documents.filter((document) => document.expiresAt && (daysUntil(document.expiresAt) ?? 99999) <= 90).map((document) => ({
    id: `document-${document.id}`,
    title: document.name,
    label: "Documento",
    status: daysUntil(document.expiresAt) !== null && daysUntil(document.expiresAt)! < 0 ? "Vencido" : "Próximo do vencimento",
    dueDate: document.expiresAt,
    href: "/controle/documentos",
    bad: (daysUntil(document.expiresAt) ?? 0) < 0,
  })), [documents]);
  const recordDeadlines = useMemo(() => active.filter((record) => {
    const days = daysUntil(record.dueDate);
    return days !== null && days <= 90;
  }).map((record) => ({ id: record.id, title: record.title, label: kindNames[record.kind] ?? KINDS[record.kind].label, status: statusLabel(record.kind, record.status), dueDate: record.dueDate, href: kindPath[record.kind] ?? "/controle", bad: isOverdue(record) })), [active]);
  const deadlines = useMemo(() => [...recordDeadlines, ...documentDeadlines].sort((a, b) => (daysUntil(a.dueDate) ?? 99999) - (daysUntil(b.dueDate) ?? 99999)).slice(0, 8), [recordDeadlines, documentDeadlines]);
  const recent = useMemo(() => [...active].sort((a, b) => String(b.updatedAt ?? b.createdAt).localeCompare(String(a.updatedAt ?? a.createdAt))).slice(0, 6), [active]);

  const overdue = active.filter(isOverdue).length + documentDeadlines.filter((item) => item.bad).length;
  const dueSoon = active.filter((record) => isDueSoon(record)).length + documentDeadlines.filter((item) => dateIsDueSoon(item.dueDate)).length;
  const pendingConditions = conditions.filter((record) => ["pendente", "em_andamento", "atrasada"].includes(recordStatus(record))).length;
  const monitoringAttention = monitorings.filter((record) => isDueSoon(record) || isOverdue(record) || ["pendente", "programado", "nao_conforme"].includes(recordStatus(record))).length;
  const complianceItems = [
    ...licenses.map((record) => !isOverdue(record) && recordStatus(record) !== "vencida"),
    ...conditions.map((record) => recordStatus(record) === "atendida"),
    ...monitorings.map((record) => recordStatus(record) === "conforme"),
    ...documents.filter((document) => document.expiresAt).map((document) => (daysUntil(document.expiresAt) ?? 0) >= 0),
  ];
  const compliance = complianceItems.length ? Math.round((complianceItems.filter(Boolean).length / complianceItems.length) * 100) : null;
  const recordDetail = (record: ControlRecord) => ({ label: record.title, status: `${kindNames[record.kind] ?? KINDS[record.kind].label} · ${statusLabel(record.kind, record.status)}`, href: kindPath[record.kind] ?? "/controle" });
  const documentDetail = (document: { name: string; expiresAt?: string | null }) => { const days = daysUntil(document.expiresAt); return { label: document.name, status: `Documento · ${days === null ? "Sem validade" : days < 0 ? "Vencido" : days <= 30 ? "Próximo do vencimento" : "Dentro do prazo"}`, href: "/controle/documentos" }; };
  const overdueDetails = [...active.filter(isOverdue).map(recordDetail), ...documents.filter((document) => (daysUntil(document.expiresAt) ?? 0) < 0).map(documentDetail)];
  const dueSoonDetails = [...active.filter((record) => isDueSoon(record)).map(recordDetail), ...documents.filter((document) => dateIsDueSoon(document.expiresAt)).map(documentDetail)];
  const pendingConditionDetails = conditions.filter((record) => ["pendente", "em_andamento", "atrasada"].includes(recordStatus(record))).map(recordDetail);
  const monitoringDetails = monitorings.filter((record) => isDueSoon(record) || isOverdue(record) || ["pendente", "programado", "nao_conforme"].includes(recordStatus(record))).map(recordDetail);
  const documentDetails = documents.map(documentDetail);

  if (recordsQuery.isLoading) return <><PageHeader eyebrow="Controle ambiental" title="Dashboard ambiental" intro="A situação geral da sua empresa, num só lugar." /><SkeletonRows rows={7} /></>;
  if (recordsQuery.isError) return <><PageHeader eyebrow="Controle ambiental" title="Dashboard ambiental" intro="A situação geral da sua empresa, num só lugar." /><ErrorState error={recordsQuery.error} onRetry={() => recordsQuery.refetch()} /></>;

  return (
    <div className="space-y-5">
      <PageHeader eyebrow="Controle ambiental" title="Dashboard ambiental" intro={`Visão geral de ${company.name}. Acompanhe o que está regular, o que se aproxima e onde é necessária atenção.`} actions={<button type="button" disabled={recordsQuery.isFetching || documentsQuery.isFetching} onClick={() => { void recordsQuery.refetch(); void documentsQuery.refetch(); }} className="inline-flex items-center gap-2 rounded-full border border-[#194D36]/15 bg-white px-3.5 py-2 text-[12.5px] font-semibold text-[#194D36] hover:bg-[#F5F9F6] disabled:cursor-wait disabled:opacity-70" aria-live="polite"><RefreshCw className={cn("h-3.5 w-3.5", (recordsQuery.isFetching || documentsQuery.isFetching) && "animate-spin")} />{recordsQuery.isFetching || documentsQuery.isFetching ? "Atualizando..." : "Atualizar dados"}</button>} />

      <section className="grid gap-4 rounded-2xl bg-[#194D36] p-5 text-white shadow-[0_16px_40px_-26px_rgba(25,77,54,.8)] md:grid-cols-[1fr_auto] md:items-center md:p-6">
        <div><div className="mb-2 flex items-center gap-2 text-[#B7DCC3]"><Gauge className="h-4 w-4" /><span className="font-mono text-[11px] uppercase tracking-[0.14em]">Índice de conformidade registrado</span></div><p className="text-[30px] font-bold tracking-tight">{compliance === null ? "—" : `${compliance}%`}</p><p className="mt-1 max-w-xl text-[13px] leading-relaxed text-white/70">Indicador calculado a partir dos estados registrados em licenças, condicionantes e monitoramentos. Não substitui a análise técnica.</p></div>
        <div className="grid grid-cols-2 gap-2 text-center sm:grid-cols-3 md:min-w-[310px]"><div className="rounded-xl bg-white/10 p-3"><p className="font-mono text-xl font-semibold">{licenses.length}</p><p className="text-[11px] text-white/65">licenças ativas</p></div><div className="rounded-xl bg-white/10 p-3"><p className="font-mono text-xl font-semibold">{conditions.length}</p><p className="text-[11px] text-white/65">condicionantes</p></div><div className="rounded-xl bg-white/10 p-3 col-span-2 sm:col-span-1"><p className="font-mono text-xl font-semibold">{monitorings.length}</p><p className="text-[11px] text-white/65">monitoramentos</p></div></div>
      </section>

      <StatStrip items={[
        { label: "Vencimentos nos próximos 30 dias", value: dueSoon, tone: dueSoon ? "warn" : "ok", details: dueSoonDetails },
        { label: "Registros em atraso ou não conformes", value: overdue, tone: overdue ? "bad" : "ok", details: overdueDetails },
        { label: "Condicionantes pendentes", value: pendingConditions, tone: pendingConditions ? "warn" : "ok", details: pendingConditionDetails },
        { label: "Monitoramentos a acompanhar", value: monitoringAttention, tone: monitoringAttention ? "warn" : "ok", details: monitoringDetails },
        { label: "Documentos no acervo", value: documents.length, tone: "mute", details: documentDetails },
      ]} />

      <div className="grid gap-5 xl:grid-cols-[1.15fr_.85fr]">
        <Panel title="Próximos vencimentos e pendências" action={<span className="text-[11.5px] text-[#58645D]">Clique em um item para abrir</span>}>
          <div className="p-2">{deadlines.length ? deadlines.map((item) => <DeadlineRow key={item.id} item={item} />) : <div className="px-4 py-10 text-center"><CheckCircle2 className="mx-auto h-8 w-8 text-[#39845B]" /><p className="mt-2 text-[14px] font-semibold text-[#194D36]">Nenhum vencimento nos próximos 90 dias</p><p className="mt-1 text-[12.5px] text-[#58645D]">Os registros com datas estão controlados neste momento.</p></div>}</div>
        </Panel>
        <Panel title="Leitura rápida" action={<ShieldCheck className="h-4 w-4 text-[#39845B]" />}>
          <div className="space-y-3 p-5 text-[13px] text-[#58645D]">
            <div className="flex gap-3"><CircleAlert className="mt-0.5 h-4 w-4 shrink-0 text-[#C98A1B]" /><p><strong className="text-[#194D36]">{dueSoon ? `${dueSoon} item(ns)` : "Nenhum item"}</strong> com vencimento nos próximos 30 dias.</p></div>
            <div className="flex gap-3"><ListChecks className="mt-0.5 h-4 w-4 shrink-0 text-[#39845B]" /><p><strong className="text-[#194D36]">{pendingConditions}</strong> condicionante(s) ainda pendente(s) ou em andamento.</p></div>
            <div className="flex gap-3"><Activity className="mt-0.5 h-4 w-4 shrink-0 text-[#39845B]" /><p><strong className="text-[#194D36]">{monitoringAttention}</strong> monitoramento(s) requer(em) acompanhamento.</p></div>
          </div>
        </Panel>
      </div>

      <div className="grid gap-5 lg:grid-cols-3"><StatusBars title="Estado das licenças" kind="license" records={licenses} /><StatusBars title="Estado das condicionantes" kind="condition" records={conditions} /><StatusBars title="Estado dos monitoramentos" kind="monitoring" records={monitorings} /></div>

      <Panel title="Atividade recente" action={<FileText className="h-4 w-4 text-[#39845B]" />}>
        <div className="divide-y divide-[#194D36]/6">{recent.length ? recent.map((record) => <Link key={record.id} href={kindPath[record.kind] ?? "/controle"} className="flex items-center gap-3 px-5 py-3 transition hover:bg-[#F5F9F6]"><span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-[#E6F2EA] text-[#39845B]"><FileText className="h-4 w-4" /></span><span className="min-w-0 flex-1"><span className="block truncate text-[13px] font-semibold text-[#194D36]">{record.title}</span><span className="text-[11.5px] text-[#58645D]">{kindNames[record.kind] ?? KINDS[record.kind].label} · atualizado {fmtDate(String(record.updatedAt ?? record.createdAt))}</span></span><Pill tone={toneFor(record.status)}>{statusLabel(record.kind, record.status)}</Pill></Link>) : <p className="p-8 text-center text-[13px] text-[#58645D]">Ainda não existem registros para apresentar.</p>}</div>
      </Panel>
    </div>
  );
}
