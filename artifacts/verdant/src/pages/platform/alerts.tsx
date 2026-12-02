import { useEffect, useMemo, useState, type FormEvent } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { BellRing, Clock3, History, Mail, Plus, RefreshCw, Send, ShieldAlert } from "lucide-react";
import {
  getGetControlIntegrationsQueryKey,
  getListControlAlertsQueryKey,
  getListControlNotificationsQueryKey,
  useGetControlIntegrations,
  useListControlAlerts,
  useListControlDocuments,
  useListControlNotifications,
  useListControlRecords,
  useSaveControlAlert,
  useTestControlAlert,
  type AlertInput,
  type ControlAlert,
  type ControlDocument,
  type ControlRecord,
} from "@workspace/api-client-react";
import { btnClass } from "@/components/site/primitives";
import { useToast } from "@/hooks/use-toast";
import { errMsg, usePlatform } from "@/platform/context";
import { EmptyState, ErrorState, Field, NativeSelect, PageHeader, Panel, Pill, SkeletonRows, fmtDateTime, inputCls } from "@/platform/ui";

type Rule = ControlAlert;
type Attempt = {
  attemptNumber: number;
  recipient: string;
  cc?: string[];
  status: "sending" | "accepted" | "failed" | "blocked" | "unknown" | string;
  providerId?: string | null;
  error?: string | null;
  startedAt?: string | null;
  finishedAt?: string | null;
};
type NotificationView = {
  id: string;
  targetTitle: string;
  recipient: string;
  cc?: string[];
  subject?: string;
  status: string;
  providerId?: string | null;
  error?: string | null;
  sentAt?: string | null;
  createdAt: string;
  attempts?: Attempt[];
  targetId?: string;
};
type TargetOption = { id: string; title: string; label: string; type: "document" | "record" };
type Draft = {
  targetType: "document" | "record";
  targetId: string;
  offsets: number[];
  recipientsText: string;
  ccText: string;
  frequency: "once" | "daily" | "weekly";
  responsible: string;
  subject: string;
  message: string;
  enabled: boolean;
};

const blankDraft = (targetType: Draft["targetType"] = "document"): Draft => ({
  targetType, targetId: "", offsets: [30, 7, 1], recipientsText: "", ccText: "",
  frequency: "once", responsible: "", subject: "Lembrete: prazo ambiental próximo",
  message: "Olá,\n\nHá um prazo ambiental próximo. Consulte o VERDANT CONTROL para revisar a obrigação e os documentos relacionados.\n\nEsta mensagem é uma notificação de acompanhamento.",
  enabled: true,
});
const offsetChoices = [{ value: 90, label: "90 dias antes" }, { value: 60, label: "60 dias antes" }, { value: 30, label: "30 dias antes" }, { value: 15, label: "15 dias antes" }, { value: 7, label: "7 dias antes" }, { value: 3, label: "3 dias antes" }, { value: 1, label: "1 dia antes" }, { value: 0, label: "No dia" }];
const statusCopy: Record<string, { label: string; tone: "ok" | "warn" | "bad" | "info" | "mute" }> = {
  accepted: { label: "Aceito pelo provedor", tone: "ok" },
  sending: { label: "Em processamento", tone: "info" },
  failed: { label: "Falha", tone: "bad" },
  blocked: { label: "Bloqueado", tone: "warn" },
  unknown: { label: "Resultado desconhecido", tone: "mute" },
};
const parseEmails = (value: string) => [...new Set(value.split(/[,\n;]+/).map((item) => item.trim().toLowerCase()).filter(Boolean))];

function IntegrationBanner({ status, loading, error, retry }: { status?: { email: boolean; sender: string; workerLastRun: string | null; notice?: string }; loading: boolean; error: unknown; retry: () => void }) {
  if (loading) return <div className="mb-5 rounded-2xl border border-[#194D36]/10 bg-white p-4"><div className="h-4 w-48 animate-pulse rounded bg-[#194D36]/10" /><div className="mt-2 h-3 w-72 animate-pulse rounded bg-[#194D36]/8" /></div>;
  if (error) return <div className="mb-5"><ErrorState error={error} onRetry={retry} /></div>;
  const ready = status?.email === true;
  return (
    <div className={`mb-5 flex flex-col gap-3 rounded-2xl border p-4 sm:flex-row sm:items-center sm:justify-between ${ready ? "border-[#39845B]/20 bg-[#E6F2EA]/65" : "border-[#C98A1B]/25 bg-[#FBF1DD]/65"}`} data-testid="status-email-integration">
      <div className="flex items-start gap-3">
        <span className={`mt-0.5 grid h-9 w-9 shrink-0 place-items-center rounded-xl ${ready ? "bg-white text-[#39845B]" : "bg-white text-[#8A5A0B]"}`}><Mail className="h-4 w-4" /></span>
        <div><div className="flex flex-wrap items-center gap-2"><p className="text-[13.5px] font-bold">{ready ? "E-mail pronto para notificações" : "Envio de e-mail bloqueado"}</p><Pill tone={ready ? "ok" : "warn"}>{ready ? "Ativo" : "Não configurado"}</Pill></div>
          <p className="mt-1 text-[12px] leading-relaxed text-[#58645D]">{status?.notice || (ready ? `Remetente: ${status?.sender || "não informado"}. Aceite pelo provedor não confirma entrega na caixa de entrada.` : "A integração de e-mail não está pronta. As regras podem ser configuradas, mas os testes permanecem indisponíveis.")}</p>
        </div>
      </div>
      <div className="shrink-0 text-[11px] text-[#58645D] sm:text-right"><span className="block font-semibold text-[#194D36]">Última execução do worker</span><span data-testid="text-worker-last-run">{status?.workerLastRun ? fmtDateTime(status.workerLastRun) : "Sem execução registrada"}</span></div>
    </div>
  );
}

function RuleEditor({ editing, targets, onCancel, onSaved }: { editing: Rule | null; targets: TargetOption[]; onCancel: () => void; onSaved: () => void }) {
  const { companyId } = usePlatform();
  const qc = useQueryClient();
  const { toast } = useToast();
  const save = useSaveControlAlert();
  const [draft, setDraft] = useState<Draft>(() => blankDraft());
  const [error, setError] = useState("");
  const [ready, setReady] = useState(false);
  // Editing/new state is initialized when the selected record changes.
  useEffect(() => {
    if (editing) {
      setDraft({ targetType: editing.targetType, targetId: editing.targetId, offsets: [...(editing.offsets ?? [])], recipientsText: (editing.recipients ?? []).join(", "), ccText: (editing.cc ?? []).join(", "), frequency: editing.frequency ?? "once", responsible: editing.responsible ?? "", subject: editing.subject ?? "", message: editing.message ?? "", enabled: editing.enabled !== false });
    } else setDraft(blankDraft());
    setError("");
    setReady(true);
  }, [editing?.id, editing]);
  const relevantTargets = targets.filter((t) => t.type === draft.targetType);
  const change = (patch: Partial<Draft>) => setDraft((current) => ({ ...current, ...patch }));
  const toggleOffset = (offset: number) => change({ offsets: draft.offsets.includes(offset) ? draft.offsets.filter((x) => x !== offset) : [...draft.offsets, offset].sort((a, b) => b - a) });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const recipients = parseEmails(draft.recipientsText);
    const cc = parseEmails(draft.ccText);
    if (!draft.targetId) return setError("Selecione o documento ou a obrigação que será acompanhada.");
    if (!draft.offsets.length) return setError("Selecione ao menos um prazo de antecedência.");
    if (!recipients.length || recipients.some((email) => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) return setError("Informe ao menos um e-mail válido para destinatário.");
    if (cc.some((email) => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) return setError("Revise os endereços de cópia.");
    if (!draft.subject.trim()) return setError("Informe o assunto da notificação.");
    setError("");
    const data: AlertInput = {
      ...(editing?.id ? { id: editing.id } : {}),
      targetType: draft.targetType, targetId: draft.targetId, offsets: draft.offsets,
      recipients, cc, frequency: draft.frequency, responsible: draft.responsible.trim(),
      subject: draft.subject.trim(), message: draft.message, enabled: draft.enabled,
    };
    save.mutate({ companyId, data }, {
      onSuccess: () => {
        void qc.invalidateQueries({ queryKey: getListControlAlertsQueryKey(companyId) });
        toast({ title: editing ? "Regra atualizada" : "Regra salva", description: "A configuração foi registrada." });
        onSaved();
      },
      onError: (cause) => setError(errMsg(cause)),
    });
  };

  if (!ready) return null;
  return (
    <form onSubmit={submit} className="space-y-5">
      <div className="flex items-center justify-between gap-3 border-b border-[#194D36]/8 pb-3"><div><p className="eyebrow">{editing ? "Editar regra" : "Nova regra"}</p><h2 className="mt-1 text-[19px] font-bold">{editing ? "Configuração de alerta" : "Criar alerta de prazo"}</h2></div><button type="button" onClick={onCancel} className="rounded-full px-3 py-2 text-[12px] font-semibold text-[#58645D] hover:bg-[#F5F9F6]" data-testid="button-close-alert-editor">Fechar</button></div>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Tipo de acompanhamento" htmlFor="alert-target-type"><NativeSelect id="alert-target-type" value={draft.targetType} onChange={(value) => change({ targetType: value as Draft["targetType"], targetId: "" })} options={[{ value: "document", label: "Documento" }, { value: "record", label: "Obrigação" }]} testId="select-alert-target-type" /></Field>
        <Field label={draft.targetType === "document" ? "Documento" : "Obrigação"} htmlFor="alert-target-id"><NativeSelect id="alert-target-id" value={draft.targetId} onChange={(value) => change({ targetId: value })} options={relevantTargets.map((t) => ({ value: t.id, label: t.label }))} placeholder={relevantTargets.length ? "Selecione um item" : "Nenhum item nesta unidade"} testId="select-alert-target" /></Field>
        <Field label="Responsável" htmlFor="alert-responsible"><input id="alert-responsible" value={draft.responsible} onChange={(e) => change({ responsible: e.target.value })} className={inputCls} maxLength={200} placeholder="Pessoa responsável pelo acompanhamento" data-testid="input-alert-responsible" /></Field>
        <Field label="Frequência" htmlFor="alert-frequency"><NativeSelect id="alert-frequency" value={draft.frequency} onChange={(value) => change({ frequency: value as Draft["frequency"] })} options={[{ value: "once", label: "Uma vez" }, { value: "daily", label: "Diária" }, { value: "weekly", label: "Semanal" }]} testId="select-alert-frequency" /></Field>
        <Field label="Destinatários" hint="Separe endereços por vírgula ou linha." full htmlFor="alert-recipients"><textarea id="alert-recipients" rows={2} value={draft.recipientsText} onChange={(e) => change({ recipientsText: e.target.value })} className={`${inputCls} h-auto py-2`} placeholder="nome@empresa.com.br" data-testid="input-alert-recipients" /></Field>
        <Field label="Cópia (CC)" hint="Opcional. Separe os endereços por vírgula ou linha." full htmlFor="alert-cc"><textarea id="alert-cc" rows={2} value={draft.ccText} onChange={(e) => change({ ccText: e.target.value })} className={`${inputCls} h-auto py-2`} placeholder="equipe@empresa.com.br" data-testid="input-alert-cc" /></Field>
        <div className="sm:col-span-2"><p className="mb-2 text-[12.5px] font-semibold">Antecedência do alerta</p><div className="grid grid-cols-2 gap-2 sm:grid-cols-4">{offsetChoices.map((item) => <label key={item.value} className={`flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 text-[12px] transition ${draft.offsets.includes(item.value) ? "border-[#39845B]/40 bg-[#E6F2EA] text-[#194D36]" : "border-[#194D36]/10 text-[#58645D] hover:bg-[#F5F9F6]"}`}><input type="checkbox" checked={draft.offsets.includes(item.value)} onChange={() => toggleOffset(item.value)} className="accent-[#39845B]" data-testid={`checkbox-alert-offset-${item.value}`} />{item.label}</label>)}</div></div>
        <Field label="Assunto" full htmlFor="alert-subject"><input id="alert-subject" value={draft.subject} onChange={(e) => change({ subject: e.target.value })} className={inputCls} maxLength={300} data-testid="input-alert-subject" /></Field>
        <Field label="Mensagem" hint="Texto enviado junto ao aviso de prazo." full htmlFor="alert-message"><textarea id="alert-message" rows={5} value={draft.message} onChange={(e) => change({ message: e.target.value })} className={`${inputCls} h-auto py-2`} maxLength={5000} data-testid="input-alert-message" /></Field>
      </div>
      <label className="flex items-center justify-between rounded-xl border border-[#194D36]/10 bg-[#F5F9F6] px-4 py-3"><span><span className="block text-[13px] font-semibold">Regra ativa</span><span className="text-[11.5px] text-[#58645D]">Quando desativada, não gera novos avisos.</span></span><input type="checkbox" checked={draft.enabled} onChange={(e) => change({ enabled: e.target.checked })} className="h-4 w-4 accent-[#39845B]" data-testid="checkbox-alert-enabled" /></label>
      {error && <p role="alert" className="rounded-lg bg-[#FBE7E4] px-3 py-2 text-[12.5px] text-[#7E2A22]" data-testid="status-alert-save-error">{error}</p>}
      <div className="flex justify-end gap-2"><button type="button" onClick={onCancel} className={btnClass("outline", "px-4 py-2.5")} data-testid="button-cancel-alert">Cancelar</button><button disabled={save.isPending} className={btnClass("primary", "px-5 py-2.5 disabled:opacity-60")} data-testid="button-save-alert">{save.isPending ? "Salvando..." : editing ? "Salvar alterações" : "Salvar regra"}</button></div>
    </form>
  );
}

function NotificationCard({ notification }: { notification: NotificationView }) {
  const [expanded, setExpanded] = useState(false);
  const status = statusCopy[notification.status] ?? { label: notification.status || "Sem status", tone: "mute" as const };
  const attempts = notification.attempts ?? [];
  return <article className="px-4 py-4 sm:px-5" data-testid={`card-notification-${notification.id}`}>
    <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
      <div className="min-w-0"><div className="flex flex-wrap items-center gap-2"><h3 className="truncate text-[14px] font-bold" data-testid={`text-notification-target-${notification.id}`}>{notification.targetTitle}</h3><Pill tone={status.tone}>{status.label}</Pill></div>
        <p className="mt-1 text-[12px] text-[#58645D]">{notification.subject || "Notificação de prazo"} · registrada {fmtDateTime(notification.createdAt)}</p>
      </div>
      <div className="shrink-0 text-left sm:text-right"><p className="font-mono text-[11px] text-[#58645D]">{notification.providerId ? `Provedor ${notification.providerId}` : "Sem ID do provedor"}</p><p className="mt-1 text-[11px] text-[#58645D]">Enviada {fmtDateTime(notification.sentAt)}</p></div>
    </div>
    <div className="mt-3 grid gap-1 rounded-xl bg-[#F5F9F6] px-3 py-2.5 text-[11.5px] sm:grid-cols-2"><p><span className="font-semibold">Destinatário: </span>{notification.recipient || "—"}</p><p><span className="font-semibold">CC: </span>{notification.cc?.join(", ") || "—"}</p></div>
    <p className="mt-2 text-[11.5px] leading-relaxed text-[#58645D]" data-testid={`text-notification-delivery-note-${notification.id}`}>“Aceito pelo provedor” significa que o Resend aceitou a solicitação; não confirma entrega na caixa de entrada.</p>
    {notification.error && <p className="mt-2 rounded-lg bg-[#FBE7E4]/70 px-3 py-2 text-[11.5px] text-[#7E2A22]" data-testid={`text-notification-error-${notification.id}`}>{notification.error}</p>}
    <div className="mt-3 flex items-center justify-between border-t border-[#194D36]/8 pt-2.5"><span className="text-[11.5px] font-semibold text-[#58645D]">{attempts.length} {attempts.length === 1 ? "tentativa registrada" : "tentativas registradas"}</span><button type="button" onClick={() => setExpanded((value) => !value)} className="inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-[11.5px] font-semibold text-[#39845B] hover:bg-[#E6F2EA]" data-testid={`button-toggle-attempts-${notification.id}`}><History className="h-3.5 w-3.5" />{expanded ? "Ocultar tentativas" : "Ver tentativas"}</button></div>
    {expanded && <div className="mt-2 space-y-2">{attempts.length ? attempts.map((attempt, index) => {
      const attemptStatus = statusCopy[attempt.status] ?? { label: attempt.status || "Sem status", tone: "mute" as const };
      return <div key={`${notification.id}-${attempt.attemptNumber}-${index}`} className="rounded-xl border border-[#194D36]/10 p-3" data-testid={`row-notification-attempt-${notification.id}-${attempt.attemptNumber}`}>
        <div className="flex flex-wrap items-center justify-between gap-2"><p className="text-[12px] font-bold">Tentativa {attempt.attemptNumber}</p><Pill tone={attemptStatus.tone}>{attemptStatus.label}</Pill></div>
        <div className="mt-2 grid gap-1 text-[11px] text-[#58645D] sm:grid-cols-2"><p><b>Destinatário:</b> {attempt.recipient || "—"}</p><p><b>CC:</b> {attempt.cc?.join(", ") || "—"}</p><p><b>Iniciada:</b> {fmtDateTime(attempt.startedAt)}</p><p><b>Finalizada:</b> {fmtDateTime(attempt.finishedAt)}</p><p className="sm:col-span-2"><b>ID do provedor:</b> {attempt.providerId || "—"}</p></div>
        {attempt.error && <p className="mt-2 text-[11px] text-[#A2332A]" data-testid={`text-attempt-error-${notification.id}-${attempt.attemptNumber}`}>{attempt.error}</p>}
      </div>;
    }) : <p className="rounded-lg bg-[#F5F9F6] px-3 py-2 text-[11.5px] text-[#58645D]">Nenhuma tentativa foi retornada para esta notificação.</p>}</div>}
  </article>;
}

export default function AlertsPage() {
  const { companyId, unitId, units, me } = usePlatform();
  const qc = useQueryClient();
  const { toast } = useToast();
  const [editing, setEditing] = useState<Rule | null>(null);
  const [showEditor, setShowEditor] = useState(false);
  const [testError, setTestError] = useState("");
  const [queued, setQueued] = useState("");
  const [historyFilter, setHistoryFilter] = useState("all");
  const alertsQuery = useListControlAlerts(companyId, { query: { queryKey: getListControlAlertsQueryKey(companyId), staleTime: 0 } });
  const docsQuery = useListControlDocuments(companyId);
  const recordsQuery = useListControlRecords(companyId, { kind: "obligation", ...(unitId ? { unitId } : {}) });
  const integrationQuery = useGetControlIntegrations(companyId, { query: { queryKey: getGetControlIntegrationsQueryKey(companyId), staleTime: 60_000 } });
  const notificationsQuery = useListControlNotifications(companyId, { query: {
    queryKey: getListControlNotificationsQueryKey(companyId), staleTime: 0, refetchInterval: 5000,
  } });
  const testMutation = useTestControlAlert();
  const docs = (docsQuery.data ?? []) as ControlDocument[];
  const records = (recordsQuery.data ?? []) as ControlRecord[];
  const targets = useMemo<TargetOption[]>(() => [
    ...docs.filter((doc) => !unitId || doc.unitId === unitId).map((doc) => ({ id: doc.id, title: doc.name, label: `${doc.name} · ${doc.category}`, type: "document" as const })),
    ...records.filter((record) => record.status !== "archived").map((record) => ({ id: record.id, title: record.title, label: record.title, type: "record" as const })),
  ], [docs, records, unitId]);
  const visibleTargetIds = useMemo(() => new Set(targets.map((target) => target.id)), [targets]);
  const rules = ((alertsQuery.data ?? []) as Rule[]).filter((rule) => visibleTargetIds.has(rule.targetId));
  const allNotifications = ((notificationsQuery.data ?? []) as unknown as NotificationView[]);
  const targetTitles = new Set(targets.map((target) => target.title));
  const notifications = allNotifications.filter((item) => item.targetId ? visibleTargetIds.has(item.targetId) : targetTitles.has(item.targetTitle))
    .filter((item) => historyFilter === "all" || item.status === historyFilter);
  const targetFor = (rule: Rule) => targets.find((target) => target.id === rule.targetId);
  const startCreate = () => { setEditing(null); setShowEditor(true); };
  const startEdit = (rule: Rule) => { setEditing(rule); setShowEditor(true); };
  const runTest = (rule: Rule) => {
    setTestError(""); setQueued("");
    testMutation.mutate({ companyId, id: rule.id }, {
      onSuccess: (response) => {
        setQueued(response.message || "Solicitação de teste enfileirada.");
        void qc.invalidateQueries({ queryKey: getListControlNotificationsQueryKey(companyId) });
        void notificationsQuery.refetch();
      },
      onError: (cause) => setTestError(errMsg(cause)),
    });
  };
  const integrationReady = integrationQuery.data?.email === true;
  const busy = alertsQuery.isLoading || docsQuery.isLoading || recordsQuery.isLoading;

  return <div>
    <PageHeader eyebrow="Comunicações · rastreabilidade" title="Alertas e histórico" intro="Configure avisos por documento ou obrigação e acompanhe cada tentativa real de notificação, com o resultado informado pelo provedor." actions={<button type="button" onClick={startCreate} className={btnClass("primary", "px-5 py-2.5")} data-testid="button-new-alert"><Plus className="h-4 w-4" />Nova regra</button>} />
    <IntegrationBanner status={integrationQuery.data} loading={integrationQuery.isLoading} error={integrationQuery.error && integrationQuery.isError ? integrationQuery.error : null} retry={() => integrationQuery.refetch()} />
    {testError && <p role="alert" className="mb-4 rounded-xl border border-[#B8463B]/20 bg-[#FBE7E4] px-4 py-3 text-[12.5px] text-[#7E2A22]" data-testid="status-alert-test-error">{testError}</p>}
    {queued && <div role="status" className="mb-4 rounded-xl border border-[#2C5A70]/20 bg-[#E8F0F4] px-4 py-3 text-[12.5px] text-[#2C5A70]" data-testid="status-alert-test-queued"><p className="font-bold">Solicitação enfileirada — resultado ainda não confirmado</p><p className="mt-1">{queued}</p><p className="mt-1">O histórico está sendo atualizado para consultar o resultado real do provedor. O teste foi enviado somente para {me.email}, conta verificada atualmente conectada; não usa os destinatários da regra.</p></div>}
    <div className="grid gap-5 xl:grid-cols-[minmax(0,1.1fr)_minmax(390px,.9fr)]">
      <section className="space-y-5">
        {showEditor && <Panel className="p-5 sm:p-6"><RuleEditor key={editing?.id ?? "new"} editing={editing} targets={targets} onCancel={() => setShowEditor(false)} onSaved={() => { setShowEditor(false); setEditing(null); }} /></Panel>}
        <Panel title={<span className="inline-flex items-center gap-2"><BellRing className="h-4 w-4 text-[#39845B]" />Regras de alerta <span className="font-mono text-[11px] text-[#58645D]">{rules.length}</span></span>} action={<button type="button" onClick={() => { void alertsQuery.refetch(); }} className="rounded-full p-2 text-[#58645D] hover:bg-[#F5F9F6]" aria-label="Atualizar regras" data-testid="button-refresh-alerts"><RefreshCw className="h-4 w-4" /></button>}>
          {busy ? <SkeletonRows rows={4} /> : alertsQuery.isError ? <div className="p-5"><ErrorState error={alertsQuery.error} onRetry={() => alertsQuery.refetch()} /></div> : !rules.length ? <EmptyState icon={<BellRing className="h-5 w-5" />} title={alertsQuery.data?.length ? "Nenhuma regra nesta unidade" : "Sem regras de alerta"} text={alertsQuery.data?.length ? "As regras existentes não correspondem à unidade selecionada. Troque o filtro ou crie uma regra para um item desta unidade." : "Associe uma regra a um documento ou obrigação para acompanhar prazos sem perder o registro de cada aviso."} action={!alertsQuery.data?.length ? <button type="button" onClick={startCreate} className={btnClass("primary", "px-4 py-2.5")} data-testid="button-empty-create-alert"><Plus className="h-4 w-4" />Criar primeira regra</button> : undefined} /> :
            <ul className="divide-y divide-[#194D36]/8">{rules.map((rule) => {
              const target = targetFor(rule);
              const canTest = rule.enabled !== false && integrationReady;
              return <li key={rule.id} className="p-4 sm:p-5" data-testid={`row-alert-rule-${rule.id}`}>
                <div className="flex items-start justify-between gap-3"><div className="min-w-0"><div className="flex flex-wrap items-center gap-2"><h3 className="truncate text-[14px] font-bold" data-testid={`text-alert-target-${rule.id}`}>{target?.title ?? "Item não localizado"}</h3><Pill tone={rule.enabled !== false ? "ok" : "mute"}>{rule.enabled !== false ? "Ativa" : "Desativada"}</Pill></div><p className="mt-1 text-[11.5px] text-[#58645D]">{rule.targetType === "document" ? "Documento" : "Obrigação"} · {rule.frequency === "daily" ? "Diária" : rule.frequency === "weekly" ? "Semanal" : "Uma vez"} · {units.find((unit) => unit.id === target?.id)?.title ?? (unitId ? units.find((unit) => unit.id === unitId)?.title : "Unidade conforme item")}</p></div><button type="button" onClick={() => startEdit(rule)} className="shrink-0 rounded-full border border-[#194D36]/12 px-3 py-1.5 text-[11.5px] font-semibold hover:bg-[#F5F9F6]" data-testid={`button-edit-alert-${rule.id}`}>Editar</button></div>
                <div className="mt-3 flex flex-wrap gap-1.5">{(rule.offsets ?? []).map((offset) => <span key={offset} className="rounded-full bg-[#F5F9F6] px-2.5 py-1 font-mono text-[10.5px] text-[#58645D]" data-testid={`value-alert-offset-${rule.id}-${offset}`}>{offset === 0 ? "No dia" : `${offset} dias antes`}</span>)}</div>
                <p className="mt-2 text-[11.5px] text-[#58645D]"><span className="font-semibold text-[#194D36]">Para:</span> {(rule.recipients ?? []).join(", ") || "Sem destinatários"}{rule.cc?.length ? <><span className="mx-1">·</span><span className="font-semibold text-[#194D36]">CC:</span> {rule.cc.join(", ")}</> : ""}</p>
                {rule.responsible && <p className="mt-1 text-[11px] text-[#58645D]">Responsável: {rule.responsible}</p>}
                <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-[#194D36]/8 pt-3">
                  {rule.enabled !== false && <button type="button" disabled={!canTest || testMutation.isPending} onClick={() => runTest(rule)} className={btnClass("outline", "px-3 py-2 text-[11.5px] disabled:cursor-not-allowed disabled:opacity-50")} title={!integrationReady ? "E-mail indisponível: teste bloqueado" : undefined} data-testid={`button-test-alert-${rule.id}`}><Send className="h-3.5 w-3.5" />Testar envio</button>}
                  {!integrationReady && rule.enabled !== false && <span className="text-[11px] font-semibold text-[#8A5A0B]" data-testid={`text-test-blocked-${rule.id}`}>Teste bloqueado: e-mail não está pronto.</span>}
                  {testMutation.isPending && <span className="text-[11px] text-[#58645D]">Enfileirando solicitação…</span>}
                </div>
              </li>;
            })}</ul>}
        </Panel>
      </section>
      <section>
        <Panel title={<span className="inline-flex items-center gap-2"><Clock3 className="h-4 w-4 text-[#39845B]" />Histórico de notificações</span>} action={<div className="w-36"><NativeSelect value={historyFilter} onChange={setHistoryFilter} options={[{ value: "accepted", label: "Aceitas" }, { value: "failed", label: "Falhas" }, { value: "blocked", label: "Bloqueadas" }, { value: "sending", label: "Em processamento" }]} placeholder="Todos os status" testId="select-history-status" /></div>}>
          <div className="border-b border-[#194D36]/8 px-4 py-2.5 text-[11px] leading-relaxed text-[#58645D]"><span className="font-semibold text-[#194D36]">Registro auditável:</span> status aceito indica aceite pelo Resend, não entrega ao destinatário. Os detalhes de cada tentativa permanecem disponíveis abaixo de cada notificação.</div>
          {notificationsQuery.isLoading ? <SkeletonRows rows={4} /> : notificationsQuery.isError ? <div className="p-5"><ErrorState error={notificationsQuery.error} onRetry={() => notificationsQuery.refetch()} /></div> : !notifications.length ? <EmptyState icon={<History className="h-5 w-5" />} title={allNotifications.length ? "Sem resultados para este status" : "Histórico ainda vazio"} text={allNotifications.length ? "Não há notificações deste tipo para a unidade selecionada. Ajuste o filtro de status." : "Quando uma notificação real for processada, seu status e as tentativas retornadas pelo provedor aparecerão aqui. Enfileirar um teste não significa sucesso."} /> :
            <div className="divide-y divide-[#194D36]/8">{notifications.map((notification) => <NotificationCard key={notification.id} notification={notification} />)}</div>}
          {!notificationsQuery.isError && <div className="flex items-center justify-between border-t border-[#194D36]/8 px-4 py-3 text-[10.5px] text-[#58645D]"><span data-testid="text-history-count">{notifications.length} registros exibidos</span><button type="button" onClick={() => void notificationsQuery.refetch()} className="inline-flex items-center gap-1 rounded-full px-2.5 py-1.5 font-semibold text-[#39845B] hover:bg-[#E6F2EA]" data-testid="button-refresh-notifications"><RefreshCw className="h-3 w-3" />Atualizar</button></div>}
        </Panel>
        <div className="mt-4 flex gap-3 rounded-xl border border-[#194D36]/10 bg-white/70 p-4 text-[11.5px] leading-relaxed text-[#58645D]"><ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-[#39845B]" /><p>O teste manual usa exclusivamente o e-mail verificado da sessão atual ({me.email}). Ele não altera nem usa os destinatários configurados na regra.</p></div>
      </section>
    </div>
  </div>;
}
