import { useMemo, useState } from "react";
import { LifeBuoy, Loader2, Search } from "lucide-react";
import { toast } from "sonner";
import { t } from "@/i18n";
import { startAssist } from "@/lib/viewOnly";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";

export interface AssistTarget {
  id: string;
  name: string;
  owner?: string | null;
  ownerEmail?: string | null;
  status?: string;
}

/**
 * Platform console > School assist (super admins only): pick a school and
 * work in it as its admin, with the owner's powers (lib/viewOnly.ts,
 * api-server lib/viewSession.ts). Unlike "View school (read only)", changes
 * are real, so it asks once before opening.
 */
export function SchoolAssist({ schools, loading, onAssist }: { schools: AssistTarget[]; loading: boolean; onAssist: (s: AssistTarget) => void }) {
  const [q, setQ] = useState("");
  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return needle ? schools.filter((s) => [s.name, s.owner, s.ownerEmail].some((v) => (v ?? "").toLowerCase().includes(needle))) : schools;
  }, [schools, q]);

  return (
    <div className="max-w-3xl space-y-5" data-testid="school-assist">
      <p className="text-sm text-muted-foreground">{t("superAdmin.assist.intro")}</p>
      <div className="relative">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
        <Input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder={t("superAdmin.searchSchoolsOrOwner")}
          aria-label={t("superAdmin.searchSchoolsOrOwner")}
          className="bg-card pl-9"
          data-testid="assist-search"
        />
      </div>
      {loading && schools.length === 0 ? (
        <div className="flex justify-center py-10"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" aria-hidden="true" /></div>
      ) : shown.length === 0 ? (
        <p className="py-10 text-center text-sm text-muted-foreground">{t("superAdmin.noSchoolsFound")}</p>
      ) : (
        <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-card">
          {shown.map((s) => (
            <li key={s.id} className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0">
                <p className="break-words font-medium text-foreground">
                  {s.name}
                  {s.status && s.status !== "active" ? <span className="ml-2 text-xs font-normal text-warning">{t("superAdmin.inactive")}</span> : null}
                </p>
                <p className="break-words text-sm text-muted-foreground">{[s.owner, s.ownerEmail].filter(Boolean).join(" · ") || "—"}</p>
              </div>
              <Button onClick={() => onAssist(s)} className="shrink-0 max-sm:w-full" data-testid={`assist-${s.id}`}>
                <LifeBuoy className="mr-2 h-4 w-4" aria-hidden="true" />
                {t("superAdmin.assist.action")}
              </Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** "Assist <school>?" : says what it does, then opens the school in this tab. */
export function AssistDialog({ school, onClose }: { school: AssistTarget | null; onClose: () => void }) {
  const [opening, setOpening] = useState(false);
  const open = async () => {
    if (!school) return;
    setOpening(true);
    try {
      await startAssist(school.id);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("superAdmin.viewOnly.startFailed"));
      setOpening(false);
      onClose();
    }
  };
  return (
    <AlertDialog open={!!school} onOpenChange={(v) => !v && !opening && onClose()}>
      <AlertDialogContent data-testid="assist-dialog">
        <AlertDialogHeader>
          <AlertDialogTitle className="break-words">{t("superAdmin.assist.confirmTitle", { school: school?.name ?? "" })}</AlertDialogTitle>
          <AlertDialogDescription>{t("superAdmin.assist.confirmBody")}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={opening}>{t("superAdmin.cancel")}</AlertDialogCancel>
          <AlertDialogAction
            onClick={(e) => {
              e.preventDefault();
              void open();
            }}
            disabled={opening}
            data-testid="assist-confirm"
          >
            {opening ? <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" /> : null}
            {opening ? t("superAdmin.viewOnly.opening") : t("superAdmin.assist.start")}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
