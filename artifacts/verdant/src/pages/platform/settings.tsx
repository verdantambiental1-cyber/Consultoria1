import { useState } from "react";
import { Settings, Trash2, Plus } from "lucide-react";
import { useDeleteControlRecord } from "@workspace/api-client-react";
import { btnClass } from "@/components/site/primitives";
import { useToast } from "@/hooks/use-toast";
import { invalidateCompany, usePlatform } from "@/platform/context";
import { RecordDialog } from "@/platform/record-form";
import { PageHeader, Panel, EmptyState, ErrorState } from "@/platform/ui";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { useQueryClient } from "@tanstack/react-query";

export default function SettingsPage() {
  const { companyId, units } = usePlatform();
  const [showUnitEditor, setShowUnitEditor] = useState(false);
  const [unitToArchive, setUnitToArchive] = useState<{ id: string; title: string } | null>(null);
  const remove = useDeleteControlRecord();
  const qc = useQueryClient();
  const { toast } = useToast();

  const archiveUnit = (id: string, title: string) => {
    setUnitToArchive({ id, title });
  };
  const confirmArchive = () => {
    if (!unitToArchive) return;
    const { id } = unitToArchive;
    remove.mutate({ companyId, id }, {
      onSuccess: () => {
        invalidateCompany(qc, companyId);
        toast({ title: "Unidade arquivada" });
        setUnitToArchive(null);
      },
      onError: () => toast({ title: "Não foi possível arquivar a unidade", description: "Tente novamente." }),
    });
  };

  return <div>
    <AlertDialog open={Boolean(unitToArchive)} onOpenChange={(open) => !remove.isPending && !open && setUnitToArchive(null)}>
      <AlertDialogContent className="rounded-2xl bg-white"><AlertDialogHeader><AlertDialogTitle className="text-[#194D36]">Arquivar esta unidade?</AlertDialogTitle><AlertDialogDescription className="text-[#58645D]">Os registos associados serão preservados e a unidade deixará de aparecer como activa.</AlertDialogDescription></AlertDialogHeader><AlertDialogFooter><AlertDialogCancel disabled={remove.isPending}>Cancelar</AlertDialogCancel><AlertDialogAction disabled={remove.isPending} onClick={(event) => { event.preventDefault(); confirmArchive(); }} className="bg-[#A2332A] text-white hover:bg-[#7E2A22]">{remove.isPending ? "A arquivar..." : "Arquivar unidade"}</AlertDialogAction></AlertDialogFooter></AlertDialogContent>
    </AlertDialog>
    <PageHeader eyebrow="Organização" title="Configurações de unidades" intro="Adicione, consulte e arquive as unidades utilizadas para organizar documentos, obrigações e alertas." />
    <div className="space-y-5">
      <Panel title={<span className="inline-flex items-center gap-2"><Settings className="h-4 w-4 text-[#39845B]" />Unidades da empresa</span>} action={<button type="button" onClick={() => setShowUnitEditor(true)} className={btnClass("primary", "px-3 py-2 text-[12px]")}><Plus className="h-3.5 w-3.5" />Adicionar</button>}>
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
