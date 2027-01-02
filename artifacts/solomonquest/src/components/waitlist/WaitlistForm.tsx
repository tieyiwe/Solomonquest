import { useEffect, useId, useRef, useState } from "react";
import { BellRing, CheckCircle2, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { t } from "@/i18n";
import { useKeptState } from "@/lib/keptState";
import { fillWords, joinWaitlist, openingText } from "@/lib/waitlist";

/**
 * "Tell me when applications open": a name and an e-mail address, on the
 * school's apply page while it (or the program) isn't taking applications.
 * The words are SolomonQuest's, in the visitor's language, until the school
 * writes its own.
 */
export function WaitlistForm({
  school,
  programs,
  chosen,
  fixed,
  words,
  opensAt,
  meanwhile,
}: {
  school: { id: string; name: string };
  /** What one can wait for. */
  programs: { id: string; name: string; opensAt?: string | null }[];
  chosen: string | null;
  /** About one program: nothing to choose. */
  fixed?: boolean;
  words?: { title: string | null; message: string | null } | null;
  /** When the school opens by itself. */
  opensAt?: string | null;
  /** Applications closed while they were applying: said so, with what they had typed about themself. */
  meanwhile?: { name: string; email: string } | null;
}) {
  const id = useId();
  // What is typed, and the thank-you, survive a change of language (lib/keptState.ts).
  const keep = `waitlist:${school.id}:${fixed ? (programs[0]?.id ?? "") : ""}:`;
  const [programId, setProgramId] = useKeptState(keep + "program", chosen && programs.some((p) => p.id === chosen) ? chosen : "");
  const [name, setName] = useKeptState(keep + "name", meanwhile?.name ?? "");
  const [email, setEmail] = useKeptState(keep + "email", meanwhile?.email ?? "");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [wrong, setWrong] = useState<"name" | "email" | null>(null);
  const [joined, setJoined] = useKeptState<string | null>(keep + "joined", null);
  // The form is gone once they joined: the keyboard and a screen reader go to the thank-you.
  const thanks = useRef<HTMLDivElement>(null);
  const sent = useRef(false);
  useEffect(() => {
    if (joined && sent.current) thanks.current?.focus();
  }, [joined]);

  // The page they were on is gone: the news comes first, also for the keyboard and a screen reader.
  const news = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    news.current?.focus();
  }, []);

  const program = programs.find((p) => p.id === programId) ?? null;
  const values = { schoolName: school.name, programName: program?.name ?? t("waitlist.form.ourPrograms") };
  // Both have to be open: the later of the two is when people can apply.
  const times = [opensAt, program?.opensAt].filter(Boolean) as string[];
  const when = fixed ? (program?.opensAt ?? null) : times.length ? times.reduce((a, b) => (Date.parse(a) > Date.parse(b) ? a : b)) : null;
  const known = fixed || !!opensAt;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const fix = (box: "name" | "email", says: string) => {
      setProblem(says);
      setWrong(box);
      document.getElementById(`${id}-${box}`)?.focus();
    };
    if (!name.trim()) return fix("name", t("waitlist.form.nameRequired"));
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) return fix("email", t("waitlist.form.emailInvalid"));
    setBusy(true);
    setProblem(null);
    setWrong(null);
    sent.current = true;
    const r = await joinWaitlist(school.id, { name: name.trim(), email: email.trim(), programId: program?.id ?? null });
    setBusy(false);
    if (r.result === "joined") setJoined(email.trim());
    else if (r.result === "open") window.location.reload();
    else setProblem(r.message ?? t("waitlist.form.failed"));
  };

  return (
    <div className="text-left">
      {meanwhile && !joined && (
        <p ref={news} tabIndex={-1} role="alert" className="mb-8 rounded-xl border border-warning/40 bg-warning/10 px-4 py-3 text-sm text-foreground focus:outline-none" data-testid="closed-meanwhile">
          {t("waitlist.form.closedMeanwhile")}
        </p>
      )}
      <div className="text-center">
        <div className="mx-auto mb-6 flex h-16 w-16 items-center justify-center rounded-full border border-gold-fill/40 bg-gold-fill/10">
          <BellRing className="h-7 w-7 text-gold-ink" aria-hidden="true" />
        </div>
        <h1 className="sq-h2 mb-4 text-balance break-words text-[color:var(--school-heading)]">
          {words?.title ? fillWords(words.title, values) : t(fixed ? "waitlist.form.titleProgram" : "waitlist.form.title", { program: values.programName })}
        </h1>
        <p className="mb-6 whitespace-pre-line break-words text-muted-foreground" data-testid="applications-closed">
          {words?.message ? fillWords(words.message, values) : t(fixed ? "waitlist.form.leadProgram" : "waitlist.form.lead", { school: school.name, program: values.programName })}
        </p>
        {when && known && (
          <p className="mb-6 rounded-xl border border-gold-fill/40 bg-gold-fill/10 px-4 py-3 text-sm font-medium text-foreground" data-testid="opens-on">
            {t("waitlist.form.opensOn", { when: openingText(when) })}
          </p>
        )}
      </div>

      {joined ? (
        <div className="rounded-2xl border border-success/30 bg-success/10 p-6 text-center focus:outline-none" role="status" ref={thanks} tabIndex={-1} data-testid="waitlist-joined">
          <CheckCircle2 className="mx-auto mb-3 h-8 w-8 text-success" aria-hidden="true" />
          <p className="font-serif text-xl font-semibold text-foreground">{t("waitlist.form.doneTitle")}</p>
          <p className="mt-2 break-words text-sm text-muted-foreground">{t("waitlist.form.doneBody", { email: joined })}</p>
        </div>
      ) : (
        <form onSubmit={submit} noValidate className="space-y-4 rounded-2xl border border-border bg-card p-5 sm:p-6" data-testid="waitlist-form">
          {!fixed && programs.length > 0 && (
            <div className="space-y-1.5">
              <Label htmlFor={`${id}-program`}>{t("waitlist.form.program")}</Label>
              <select id={`${id}-program`} value={programId} onChange={(e) => setProgramId(e.target.value)} className="h-11 w-full min-w-0 rounded-md border border-input bg-background px-3 text-base sm:text-sm">
                <option value="">{t("waitlist.form.anyProgram")}</option>
                {programs.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            </div>
          )}
          <div className="space-y-1.5">
            <Label htmlFor={`${id}-name`}>{t("waitlist.form.name")}</Label>
            <Input id={`${id}-name`} className="h-11" autoComplete="name" maxLength={100} value={name} aria-invalid={wrong === "name"} aria-describedby={wrong === "name" ? `${id}-problem` : undefined} onChange={(e) => { setName(e.target.value); setProblem(null); setWrong(null); }} required />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor={`${id}-email`}>{t("waitlist.form.email")}</Label>
            <Input id={`${id}-email`} className="h-11" type="email" inputMode="email" autoComplete="email" maxLength={254} placeholder={t("schoolSite.guest.emailPlaceholder")} value={email} aria-invalid={wrong === "email"} aria-describedby={wrong === "email" ? `${id}-problem` : undefined} onChange={(e) => { setEmail(e.target.value); setProblem(null); setWrong(null); }} required />
          </div>
          {problem && <p id={`${id}-problem`} className="text-sm text-destructive" role="alert">{problem}</p>}
          <Button type="submit" className="h-auto min-h-11 w-full whitespace-normal py-2.5" disabled={busy}>
            {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
            {t("waitlist.form.submit")}
          </Button>
          <p className="text-center text-xs text-muted-foreground">{t("waitlist.form.privacy", { school: school.name })}</p>
        </form>
      )}
    </div>
  );
}
