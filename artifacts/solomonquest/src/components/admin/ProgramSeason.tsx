import { schoolToday } from "@/lib/schoolDay";
import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { CalendarClock, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { getListProgramsQueryKey, useListPrograms, useUpdateProgram } from "@workspace/api-client-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { day } from "@/components/accounting/shared";
import { t } from "@/i18n";

/**
 * The end of a program's season. Nothing closes by itself (classes get
 * postponed): the admin is reminded here, and by notification
 * (api-server lib/programReminders.ts), to close a program whose finish date
 * has passed or to move that date. Closing it asks for the next season's.
 */
export interface SeasonProgram {
  id: string;
  name: string;
  isActive?: boolean;
  startDate?: string | null;
  endDate?: string | null;
}
export type SeasonStep = "close" | "extend" | "next";
export interface SeasonTask {
  program: SeasonProgram;
  step: SeasonStep;
}

const P = "admin.programs.season";

export const hasFinished = (p: SeasonProgram) => !!p.endDate && p.endDate < schoolToday();

/** Close a program, move its finish date, or set the next season's dates. */
export function ProgramSeasonDialog({ task, onChange }: { task: SeasonTask | null; onChange: (task: SeasonTask | null) => void }) {
  const queryClient = useQueryClient();
  const update = useUpdateProgram();
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");
  const [openNow, setOpenNow] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setStart("");
    setEnd("");
    setOpenNow(true);
    setError(null);
  }, [task?.program.id, task?.step]);

  if (!task) return null;
  const { program, step } = task;
  const name = program.name;
  const save = (data: Record<string, unknown>, done: () => void) =>
    update.mutate(
      { id: program.id, data },
      {
        onSuccess: () => {
          queryClient.invalidateQueries({ queryKey: getListProgramsQueryKey() });
          queryClient.invalidateQueries({ queryKey: ["admin-dashboard"] });
          done();
        },
        onError: () => setError(t("admin.programs.updateFailed")),
      },
    );

  const submit = () => {
    if (update.isPending) return;
    setError(null);
    if (step === "close") {
      save({ isActive: false }, () => {
        toast.success(t(`${P}.closed`, { name }));
        onChange({ program: { ...program, isActive: false }, step: "next" });
      });
      return;
    }
    const from = step === "extend" ? (program.startDate ?? "") : start;
    if (!from || !end) return setError(t("admin.programs.datesRequired"));
    if (end < from) return setError(t("admin.programs.datesOrder"));
    if (end < schoolToday()) return setError(t(`${P}.futureOnly`));
    save(step === "extend" ? { endDate: end } : { startDate: start, endDate: end, ...(openNow ? { isActive: true } : {}) }, () => {
      toast.success(t(`${P}.datesSaved`, { name }));
      onChange(null);
    });
  };

  return (
    <Dialog open onOpenChange={(o) => { if (!o && !update.isPending) onChange(null); }}>
      <DialogContent className="sm:max-w-md max-h-[90vh] overflow-y-auto" data-testid={`season-${step}`}>
        <DialogHeader>
          <DialogTitle className="break-words">{t(`${P}.${step}Title`, { name })}</DialogTitle>
          <DialogDescription>{t(`${P}.${step}Body`)}</DialogDescription>
        </DialogHeader>
        <form
          id="season-form"
          className="space-y-4"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          {step === "close" && (
            <button
              type="button"
              className="min-h-10 text-left text-sm font-medium text-primary underline-offset-2 hover:underline"
              data-testid="season-postponed"
              onClick={() => onChange({ program, step: "extend" })}
            >
              {t(`${P}.postponed`)}
            </button>
          )}
          {step === "next" && (
            <div className="space-y-1.5">
              <Label htmlFor="season-start">{t("admin.programs.startDate")}</Label>
              <Input id="season-start" type="date" value={start} onChange={(e) => setStart(e.target.value)} />
            </div>
          )}
          {step !== "close" && (
            <div className="space-y-1.5">
              <Label htmlFor="season-end">{t("admin.programs.endDate")}</Label>
              <Input id="season-end" type="date" min={start || schoolToday()} value={end} onChange={(e) => setEnd(e.target.value)} />
            </div>
          )}
          {step === "next" && (
            <div className="flex items-center justify-between gap-3 rounded-lg border p-3">
              <div className="min-w-0">
                <Label htmlFor="season-open" className="text-sm font-medium">{t(`${P}.openNow`)}</Label>
                <p className="text-xs text-muted-foreground">{t(`${P}.openNowHint`)}</p>
              </div>
              <Switch id="season-open" checked={openNow} onCheckedChange={setOpenNow} />
            </div>
          )}
          {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
        </form>
        <DialogFooter className="gap-2">
          <Button type="button" variant="outline" disabled={update.isPending} onClick={() => onChange(null)} data-testid="season-later">
            {step === "next" ? t(`${P}.later`) : t("common.cancel")}
          </Button>
          <Button type="submit" form="season-form" disabled={update.isPending} data-testid="season-save">
            {update.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            {step === "close" ? t(`${P}.close`) : t(`${P}.saveDates`)}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** "2 programs have finished": the open programs past their finish date, each with Close and Change finish date. */
export function FinishedProgramsPrompt() {
  const { data: programs } = useListPrograms();
  const [task, setTask] = useState<SeasonTask | null>(null);
  const finished = (programs ?? []).filter((p) => p.isActive !== false && hasFinished(p));
  return (
    <>
      {finished.length > 0 && (
        <section className="rounded-xl border border-warning/40 bg-warning/10 p-4 sm:p-5" aria-labelledby="finished-programs-heading" data-testid="finished-programs">
          <h2 id="finished-programs-heading" className="flex items-center gap-2 text-base font-semibold text-foreground">
            <CalendarClock className="h-5 w-5 shrink-0 text-warning" aria-hidden="true" />
            {t(`${P}.eyebrow`, { count: finished.length })}
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">{t(`${P}.lead`)}</p>
          <ul className="mt-3 divide-y divide-border/60">
            {finished.map((p) => (
              <li key={p.id} className="flex flex-col gap-2 py-3 sm:flex-row sm:items-center sm:justify-between" data-testid={`finished-${p.id}`}>
                <div className="min-w-0">
                  <p className="break-words text-sm font-medium text-foreground">{p.name}</p>
                  <p className="text-xs text-muted-foreground">{t(`${P}.finishedOn`, { date: day(p.endDate) })}</p>
                </div>
                <div className="sq-wrap-buttons flex flex-wrap gap-2 sm:shrink-0">
                  <Button size="sm" onClick={() => setTask({ program: p, step: "close" })} data-testid="finished-close">{t(`${P}.close`)}</Button>
                  <Button size="sm" variant="outline" onClick={() => setTask({ program: p, step: "extend" })} data-testid="finished-extend">{t(`${P}.extend`)}</Button>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}
      <ProgramSeasonDialog task={task} onChange={setTask} />
    </>
  );
}
