import { useId, useRef, useState } from "react";
import { CalendarClock, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { t } from "@/i18n";
import { fromLocalInput, openingText, toLocalInput } from "@/lib/waitlist";

/** Which clock the times below are on, so an admin abroad isn't an hour off. */
const zone = () => Intl.DateTimeFormat().resolvedOptions().timeZone?.replace(/_/g, " ") ?? "";

/** The date and time box, for a form that saves it itself (a program). */
export function OpeningTimeField({ value, onChange, label, hint, autoFocus }: { value: string; onChange: (v: string) => void; label: string; hint: string; autoFocus?: boolean }) {
  const id = useId();
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <Input id={id} type="datetime-local" autoFocus={autoFocus} className="w-auto min-w-0 max-w-full flex-1 basis-52" min={toLocalInput(new Date(Date.now() + 60_000).toISOString())} value={value} onChange={(e) => onChange(e.target.value)} />
        {value && <Button type="button" variant="ghost" size="sm" onClick={() => onChange("")}>{t("waitlist.schedule.clear")}</Button>}
      </div>
      <p className="text-xs text-muted-foreground">{hint} {zone() && t("waitlist.schedule.zone", { zone: zone() })}</p>
    </div>
  );
}

/** What is wrong with a time typed in the box, or null. */
export function openingProblem(value: string): string | null {
  if (!value) return null;
  const iso = fromLocalInput(value);
  if (!iso) return t("waitlist.schedule.invalid");
  if (Date.parse(iso) <= Date.now()) return t("waitlist.schedule.past");
  if (Date.parse(iso) > Date.now() + 2 * 366 * 86_400_000) return t("waitlist.schedule.far");
  return null;
}

/** On the Admissions page while applications are closed: choose when they open by themselves. */
export function ScheduleOpening({ opensAt, onSave }: { opensAt: string | null; onSave: (at: string | null) => Promise<boolean> }) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  // The button that was pressed goes away with the form: the keyboard stays in this box.
  const box = useRef<HTMLElement>(null);
  const close = () => {
    setEditing(false);
    setTimeout(() => box.current?.querySelector("button")?.focus(), 0);
  };
  const save = async (at: string | null) => {
    setBusy(true);
    const saved = await onSave(at);
    setBusy(false);
    if (saved) close();
  };
  const submit = () => {
    const wrong = value ? openingProblem(value) : t("waitlist.schedule.invalid");
    setProblem(wrong);
    // Unchanged: nothing to save (the hour that comes twice in autumn would move to the first one).
    if (!wrong && value === toLocalInput(opensAt)) return close();
    if (!wrong) void save(fromLocalInput(value));
  };

  return (
    <section ref={box} className="rounded-2xl border bg-card p-4 sm:p-5" aria-label={t("waitlist.schedule.title")} data-testid="schedule-opening">
      <div className="flex flex-wrap items-start gap-3">
        <CalendarClock className="mt-0.5 h-5 w-5 shrink-0 text-gold-ink" aria-hidden="true" />
        <div className="min-w-0 flex-1 basis-60">
          <p className="font-medium text-foreground">{opensAt ? t("waitlist.schedule.planned", { when: openingText(opensAt) }) : t("waitlist.schedule.title")}</p>
          <p className="mt-0.5 text-sm text-muted-foreground">{t(opensAt ? "waitlist.schedule.plannedHint" : "waitlist.schedule.hint")}</p>
        </div>
        {!editing && (
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="outline" size="sm" className="h-auto min-h-9 whitespace-normal" onClick={() => { setValue(toLocalInput(opensAt)); setProblem(null); setEditing(true); }}>
              {t(opensAt ? "waitlist.schedule.change" : "waitlist.schedule.choose")}
            </Button>
            {opensAt && <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => void save(null)}>{t("waitlist.schedule.cancelPlan")}</Button>}
          </div>
        )}
      </div>
      {editing && (
        <div className="mt-4 space-y-3 border-t pt-4">
          <OpeningTimeField value={value} onChange={(v) => { setValue(v); setProblem(null); }} label={t("waitlist.schedule.label")} hint={t("waitlist.schedule.auto")} autoFocus />
          {problem && <p className="text-sm text-destructive" role="alert">{problem}</p>}
          <div className="flex flex-wrap gap-2">
            <Button type="button" size="sm" disabled={busy} onClick={submit}>{busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}{t("waitlist.schedule.save")}</Button>
            <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={close}>{t("common.cancel")}</Button>
          </div>
        </div>
      )}
    </section>
  );
}
