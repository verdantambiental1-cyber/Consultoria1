import { useEffect, useState } from "react";
import { Clipboard, Loader2, RefreshCw, ShieldAlert } from "lucide-react";
import { btnClass } from "@/components/site/primitives";
import { ErrorState, PageHeader, Panel } from "@/platform/ui";

type Diagnostic = { documents: unknown[]; bucketObjects: unknown[]; summary: { docsComObjecto: number; docsSemObjecto: number; objectosOrfaos: number } };

export default function AdminDiagnosticPage() {
  const [data, setData] = useState<Diagnostic | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);
  const [copied, setCopied] = useState(false);
  const load = async () => {
    setLoading(true); setError(null);
    try {
      const response = await fetch("/api/admin/storage-diagnostic", { method: "GET", credentials: "include", headers: { Accept: "application/json" } });
      const payload = await response.json() as Diagnostic & { error?: string };
      if (!response.ok) throw new Error(payload.error || "Não foi possível executar o diagnóstico.");
      setData(payload);
    }
    catch (cause) { setError(cause); }
    finally { setLoading(false); }
  };
  useEffect(() => { void load(); }, []);
  const text = data ? JSON.stringify(data, null, 2) : "";
  const copy = async () => { if (!text) return; await navigator.clipboard.writeText(text); setCopied(true); window.setTimeout(() => setCopied(false), 1800); };
  return <div className="space-y-5">
    <PageHeader eyebrow="Administração · somente leitura" title="Diagnóstico do armazenamento" intro="Cruza os objectos privados do Storage com os registos da D1. Esta página não apaga nem altera dados." actions={<div className="flex gap-2"><button type="button" onClick={() => void load()} className={btnClass("outline", "px-4 py-2.5")} disabled={loading}><RefreshCw className={loading ? "h-4 w-4 animate-spin" : "h-4 w-4"} />Actualizar</button><button type="button" onClick={() => void copy()} className={btnClass("primary", "px-4 py-2.5")} disabled={!data}><Clipboard className="h-4 w-4" />{copied ? "Copiado" : "Copiar"}</button></div>} />
    {error ? <ErrorState error={error} onRetry={() => void load()} /> : loading ? <Panel><div className="flex items-center gap-2 p-6 text-[13px] text-[#58645D]"><Loader2 className="h-4 w-4 animate-spin" />A consultar D1 e o armazenamento…</div></Panel> : data ? <>
      <div className="grid gap-3 sm:grid-cols-3"><Panel><div className="p-4"><p className="text-[11px] text-[#58645D]">Documentos com objecto</p><p className="mt-1 text-2xl font-bold text-[#1F6A43]">{data.summary.docsComObjecto}</p></div></Panel><Panel><div className="p-4"><p className="text-[11px] text-[#58645D]">Documentos sem objecto</p><p className="mt-1 text-2xl font-bold text-[#A2332A]">{data.summary.docsSemObjecto}</p></div></Panel><Panel><div className="p-4"><p className="text-[11px] text-[#58645D]">Objectos órfãos</p><p className="mt-1 text-2xl font-bold text-[#8A5A0B]">{data.summary.objectosOrfaos}</p></div></Panel></div>
      <Panel title={<span className="inline-flex items-center gap-2"><ShieldAlert className="h-4 w-4 text-[#8A5A0B]" />Resultado bruto do diagnóstico</span>}><pre className="max-h-[70dvh] overflow-auto whitespace-pre-wrap break-all p-5 text-[11px] leading-relaxed text-[#194D36]">{text}</pre></Panel>
    </> : null}
  </div>;
}
