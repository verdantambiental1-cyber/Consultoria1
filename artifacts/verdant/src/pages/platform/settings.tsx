import { useState } from "react";
import { Settings, Trash2, Plus, UserRound, ShieldCheck } from "lucide-react";
import { useClerk, useUser } from "@clerk/react";
import { useDeleteControlRecord } from "@workspace/api-client-react";
import { btnClass } from "@/components/site/primitives";
import { useToast } from "@/hooks/use-toast";
import { invalidateCompany, usePlatform } from "@/platform/context";
import { RecordDialog } from "@/platform/record-form";
import { PageHeader, Panel, EmptyState, ErrorState } from "@/platform/ui";
import { useQueryClient } from "@tanstack/react-query";

export default function SettingsPage() {
  const { companyId, units } = usePlatform();
  const { openUserProfile } = useClerk();
  const { user } = useUser();
  const [showUnitEditor, setShowUnitEditor] = useState(false);
  const remove = useDeleteControlRecord();
  const qc = useQueryClient();
  const { toast } = useToast();

  const archiveUnit = (id: string, title: string) => {
    if (!window.confirm(`Arquivar a unidade “${title}”? Os registos associados serão preservados.`)) return;
    remove.mutate({ companyId, id }, {
      onSuccess: () => {
        invalidateCompany(qc, companyId);
        toast({ title: "Unidade arquivada" });
      },
      onError: (error) => toast({ title: "Não foi possível arquivar a unidade", description: error instanceof Error ? error.message : "Tente novamente." }),
    });
  };

  return <div>
    <PageHeader eyebrow="Conta e organização" title="Configurações" intro="Gerencie os seus dados de acesso e as unidades da empresa sem sair da área autenticada." />
    <div className="space-y-5">
      <Panel title={<span className="inline-flex items-center gap-2"><Settings className="h-4 w-4 text-[#39845B]" />A minha conta</span>}>
        <div className="flex flex-col gap-5 p-5 sm:p-7 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex items-start gap-4">
            <div className="grid h-12 w-12 shrink-0 place-items-center rounded-2xl bg-[#E6F2EA] text-[#39845B]"><UserRound className="h-5 w-5" /></div>
            <div>
              <p className="text-[16px] font-bold text-[#194D36]">{user?.fullName || user?.firstName || "Utilizador"}</p>
              <p className="mt-1 text-[13px] text-[#58645D]">{user?.primaryEmailAddress?.emailAddress || "Conta autenticada pelo Clerk"}</p>
              <p className="mt-3 max-w-2xl text-[12.5px] leading-relaxed text-[#58645D]">O Clerk gere de forma segura o seu e-mail, palavra-passe e métodos de acesso. As alterações são feitas directamente no provedor de autenticação, sem guardar credenciais na aplicação.</p>
            </div>
          </div>
          <button type="button" onClick={() => openUserProfile()} className={btnClass("primary", "shrink-0 px-5 py-3")}><ShieldCheck className="h-4 w-4" />Gerir a minha conta</button>
        </div>
      </Panel>
      <Panel title={<span>Unidades da empresa</span>} action={<button type="button" onClick={() => setShowUnitEditor(true)} className={btnClass("primary", "px-3 py-2 text-[12px]")}><Plus className="h-3.5 w-3.5" />Adicionar</button>}>
        {showUnitEditor && <RecordDialog kind="unit" open={showUnitEditor} onOpenChange={setShowUnitEditor} />}
        {remove.isError && <div className="p-4 pb-0"><ErrorState error={remove.error} /></div>}
        {!units.length ? <EmptyState icon={<Settings className="h-5 w-5" />} title="Sem unidades" text="Adicione a primeira unidade para organizar documentos, obrigações e alertas." action={<button type="button" onClick={() => setShowUnitEditor(true)} className={btnClass("outline", "px-4 py-2.5")}><Plus className="h-4 w-4" />Adicionar unidade</button>} /> :
          <ul className="divide-y divide-[#194D36]/8">{units.map((unit) => <li key={unit.id} className="flex items-center justify-between gap-3 p-4 sm:p-5">
            <div className="min-w-0"><p className="truncate text-[13.5px] font-bold">{unit.title}</p><p className="mt-1 text-[11.5px] text-[#58645D]">{String(unit.data?.city ?? "Unidade activa")}{unit.data?.state ? ` · ${String(unit.data.state)}` : ""}</p></div>
            <button type="button" disabled={remove.isPending} onClick={() => archiveUnit(unit.id, unit.title)} className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-[#B8463B]/20 px-3 py-2 text-[11.5px] font-semibold text-[#A2332A] hover:bg-[#FBE7E4] disabled:opacity-50" title="Arquivar unidade"><Trash2 className="h-3.5 w-3.5" />Remover</button>
          </li>)}</ul>}
      </Panel>
    </div>
  </div>;
}
