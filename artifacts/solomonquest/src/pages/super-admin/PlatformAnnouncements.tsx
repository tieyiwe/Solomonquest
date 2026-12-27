import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Loader2, Mail, Megaphone, Undo2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { EmptyState, LoadFailed, LoadingRows } from "@/components/common/States";
import { ApiError, apiJson } from "@/lib/apiClient";
import { useSubmissionId } from "@/lib/submissionId";
import { getLocale, hasKey, SUPPORTED_LANGUAGES, t, type Locale } from "@/i18n";
import { formatDate, formatDateTime, formatNumber } from "@/i18n/format";

/** Console → Announcements (super admins only): to schools' owners and admins. API: routes/platform-announcements.ts. */
type Texts = Partial<Record<Locale, { title: string; body: string }>>;
interface Sent {
  id: string;
  texts: Texts;
  link: string | null;
  audience: "owners" | "admins";
  schools: (string | null)[] | null;
  endsAt: string | null;
  byEmail: boolean;
  createdAt: string;
  createdBy: string | null;
  withdrawnAt: string | null;
  state: "withdrawn" | "ended" | "sending" | "showing";
  people: number;
  seen: number;
  dismissed: number;
  emailed: number;
  emailFailed: number;
}
const URL = "/api/super-admin/platform-announcements";
const KEY = ["super-admin", "platform-announcements"];
const TITLE_MAX = 150;
const BODY_MAX = 3000;
const nameOf = (l: string) => SUPPORTED_LANGUAGES.find((x) => x.code === l)?.nativeLabel ?? l;
const errorText = (e: unknown): string => {
  const code = ((e instanceof ApiError ? e.body : null) as { code?: string } | null)?.code;
  return code && hasKey(`superAdmin.announce.errors.${code}`) ? t(`superAdmin.announce.errors.${code}`) : t("superAdmin.announce.errors.other");
};

export default function PlatformAnnouncements({ refreshKey }: { refreshKey: number }) {
  const q = useQuery({
    queryKey: KEY,
    queryFn: () => apiJson<{ emailReady: boolean; announcements: Sent[] }>(URL),
    staleTime: 0,
    retry: (n, e) => n < 1 && !(e instanceof ApiError && e.status < 600 && (e.body as { code?: string } | null)?.code === "setup_missing"),
    // While one is going out: how far it is.
    refetchInterval: (x) => (x.state.data?.announcements.some((a) => a.state === "sending") ? 4000 : false),
  });
  const { refetch } = q;
  useEffect(() => {
    if (refreshKey) void refetch();
  }, [refreshKey, refetch]);
  const [taking, setTaking] = useState<Sent | null>(null);
  const [busy, setBusy] = useState(false);

  if (q.data === undefined) {
    if (!q.isError) return <LoadingRows />;
    const setup = q.error instanceof ApiError && (q.error.body as { code?: string } | null)?.code === "setup_missing";
    return setup ? <p role="alert" className="max-w-2xl rounded-lg border border-warning/40 bg-warning/10 p-4 text-sm" data-testid="announce-setup">{t("superAdmin.announce.errors.setup_missing")}</p> : <LoadFailed onRetry={() => void refetch()} />;
  }
  const list = q.data.announcements;
  const withdraw = async (a: Sent) => {
    setBusy(true);
    try {
      await apiJson(`${URL}/${a.id}/withdraw`, { method: "POST", json: {} });
      toast.success(t("superAdmin.announce.withdrawn"));
      setTaking(null);
    } catch (e) {
      toast.error(errorText(e));
    } finally {
      setBusy(false);
      void refetch();
    }
  };
  return (
    <div className="max-w-3xl space-y-8">
      <Composer emailReady={q.data.emailReady} onSent={() => void refetch()} />
      <section aria-labelledby="announce-sent" className="space-y-3">
        <h2 id="announce-sent" className="text-base font-medium text-foreground">{t("superAdmin.announce.sentTitle")}</h2>
        {list.length === 0 && <EmptyState compact icon={Megaphone} title={t("superAdmin.announce.none")} />}
        {list.map((a) => (
          <SentCard key={a.id} a={a} onWithdraw={() => setTaking(a)} />
        ))}
      </section>
      <AlertDialog open={!!taking} onOpenChange={(o) => !o && !busy && setTaking(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("superAdmin.announce.withdrawAsk")}</AlertDialogTitle>
            <AlertDialogDescription>{t(taking?.byEmail ? "superAdmin.announce.withdrawBodyEmail" : "superAdmin.announce.withdrawBody")}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>{t("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction disabled={busy} onClick={(e) => { e.preventDefault(); if (taking) void withdraw(taking); }}>{t("superAdmin.announce.withdraw")}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

const STATE: Record<Sent["state"], string> = {
  showing: "bg-success/10 text-success",
  sending: "bg-primary/10 text-primary",
  ended: "bg-muted text-muted-foreground",
  withdrawn: "bg-muted text-muted-foreground",
};

function SentCard({ a, onWithdraw }: { a: Sent; onWithdraw: () => void }) {
  const first = (a.texts[getLocale()] ? getLocale() : (Object.keys(a.texts)[0] as Locale)) ?? "en";
  const text = a.texts[first];
  const where = a.schools === null ? t("superAdmin.announce.everySchool") : a.schools.map((s) => s ?? t("superAdmin.announce.deletedSchool")).join(", ");
  return (
    <article className="rounded-lg border border-border bg-card p-4" data-testid="sent-announcement">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <h3 className="min-w-0 break-words font-medium text-foreground" lang={first}>{text?.title}</h3>
        <span className={`shrink-0 rounded-full px-2.5 py-0.5 text-xs ${STATE[a.state]}`}>{t(`superAdmin.announce.state.${a.state}`)}</span>
      </div>
      <p className="mt-1 whitespace-pre-line break-words text-sm text-foreground/80 line-clamp-4" lang={first}>{text?.body}</p>
      <dl className="mt-3 space-y-1 text-xs text-muted-foreground">
        <div>{a.createdBy ? t("superAdmin.announce.sentBy", { name: a.createdBy, date: formatDateTime(a.createdAt) }) : formatDateTime(a.createdAt)}</div>
        <div className="break-words">{t(`superAdmin.announce.to.${a.audience}`)} · {where}</div>
        <div>{t("superAdmin.announce.languages", { list: Object.keys(a.texts).map(nameOf).join(", ") })}{a.endsAt && ` · ${t("superAdmin.announce.until", { date: formatDate(a.endsAt) })}`}</div>
      </dl>
      <p className="mt-3 text-sm text-foreground" data-testid="announce-counts">
        {t("superAdmin.announce.counts", { seen: formatNumber(a.seen), people: formatNumber(a.people), dismissed: formatNumber(a.dismissed) })}
        {a.byEmail && ` ${t("superAdmin.announce.emailCounts", { sent: formatNumber(a.emailed), failed: formatNumber(a.emailFailed) })}`}
      </p>
      {!a.withdrawnAt && a.state !== "ended" && (
        <Button size="sm" variant="outline" className="mt-3" onClick={onWithdraw}>
          <Undo2 className="h-4 w-4" aria-hidden="true" /> {t("superAdmin.announce.withdraw")}
        </Button>
      )}
    </article>
  );
}

function Composer({ emailReady, onSent }: { emailReady: boolean; onSent: () => void }) {
  const [lang, setLang] = useState<Locale>(getLocale());
  const [texts, setTexts] = useState<Texts>({});
  const [link, setLink] = useState("");
  const [audience, setAudience] = useState<"owners" | "admins">("admins");
  const [some, setSome] = useState(false);
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [ends, setEnds] = useState("");
  const [byEmail, setByEmail] = useState(false);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submission = useSubmissionId();

  const filled = Object.entries(texts).filter(([, v]) => v!.title.trim() || v!.body.trim()) as [Locale, { title: string; body: string }][];
  const half = filled.find(([, v]) => !v.title.trim() || !v.body.trim());
  const now = texts[lang] ?? { title: "", body: "" };
  const edit = (patch: Partial<typeof now>) => setTexts({ ...texts, [lang]: { ...now, ...patch } });

  const check = () => {
    const v = link.trim();
    const problem = !filled.length
      ? t("superAdmin.announce.errors.texts_invalid")
      : half
        ? t("superAdmin.announce.errors.half", { language: nameOf(half[0]) })
        : v && !/^(https:\/\/[^\s\\]+\.[^\s\\]+|\/(?![/\\])[^\s\\]*)$/i.test(v)
          ? t("superAdmin.announce.errors.link_invalid")
          : some && !chosen.size
            ? t("superAdmin.announce.errors.schools_invalid")
            : null;
    setError(problem);
    if (!problem) setAsking(true);
  };
  const body = {
    texts: Object.fromEntries(filled),
    link: link.trim() || null,
    audience,
    schoolIds: some ? [...chosen].sort() : null,
    // To the end of that day, where the super admin is.
    endsAt: ends ? new Date(`${ends}T23:59:59`).toISOString() : null,
    byEmail,
  };
  const send = async () => {
    setBusy(true);
    setError(null);
    try {
      await apiJson(URL, { method: "POST", json: { ...body, requestId: submission.idFor(body) } });
      submission.done();
      toast.success(t("superAdmin.announce.sent"));
      setTexts({});
      setLink("");
      setEnds("");
      setByEmail(false);
      setSome(false);
      setChosen(new Set());
      onSent();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setAsking(false);
      setBusy(false);
    }
  };
  const today = new Date();
  const tomorrow = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1);
  const minDay = `${tomorrow.getFullYear()}-${String(tomorrow.getMonth() + 1).padStart(2, "0")}-${String(tomorrow.getDate()).padStart(2, "0")}`;

  return (
    <section aria-labelledby="announce-new" className="space-y-5 rounded-lg border border-border bg-card p-4 sm:p-5" data-testid="announce-composer">
      <div>
        <h2 id="announce-new" className="text-base font-medium text-foreground">{t("superAdmin.announce.newTitle")}</h2>
        <p className="mt-0.5 text-xs text-muted-foreground">{t("superAdmin.announce.intro")}</p>
      </div>

      <div className="space-y-3">
        <div role="group" aria-label={t("superAdmin.announce.writeIn")} className="flex flex-wrap gap-2">
          {SUPPORTED_LANGUAGES.map((l) => {
            const done = filled.some(([k]) => k === l.code);
            return (
              <Button key={l.code} type="button" size="sm" variant={l.code === lang ? "default" : "outline"} aria-pressed={l.code === lang} onClick={() => setLang(l.code)}>
                {l.nativeLabel}{done && <span aria-hidden="true"> ✓</span>}{done && <span className="sr-only"> ({t("superAdmin.announce.written")})</span>}
              </Button>
            );
          })}
        </div>
        <p className="text-xs text-muted-foreground">{t("superAdmin.announce.languageHint")}</p>
        <div className="space-y-1">
          <Label htmlFor="announce-title">{t("superAdmin.announce.title", { language: nameOf(lang) })}</Label>
          <Input id="announce-title" lang={lang} value={now.title} maxLength={TITLE_MAX} onChange={(e) => edit({ title: e.target.value })} />
        </div>
        <div className="space-y-1">
          <Label htmlFor="announce-body">{t("superAdmin.announce.body", { language: nameOf(lang) })}</Label>
          <Textarea id="announce-body" lang={lang} rows={6} value={now.body} maxLength={BODY_MAX} onChange={(e) => edit({ body: e.target.value })} />
          <p className="text-xs text-muted-foreground">{t("superAdmin.announce.plainText")}</p>
        </div>
      </div>

      <div className="space-y-1">
        <Label htmlFor="announce-link">{t("superAdmin.announce.link")}</Label>
        <Input id="announce-link" inputMode="url" value={link} onChange={(e) => setLink(e.target.value)} placeholder="https://" />
        <p className="text-xs text-muted-foreground">{t("superAdmin.announce.linkHint")}</p>
      </div>

      <fieldset className="space-y-2">
        <legend className="text-sm font-medium">{t("superAdmin.announce.who")}</legend>
        {(["admins", "owners"] as const).map((a) => (
          <label key={a} className="flex min-h-9 items-center gap-2 text-sm">
            <input type="radio" name="announce-audience" className="h-6 w-6 shrink-0 accent-primary" checked={audience === a} onChange={() => setAudience(a)} /> {t(`superAdmin.announce.to.${a}`)}
          </label>
        ))}
        <p className="text-xs text-muted-foreground">{t("superAdmin.announce.neverTo")}</p>
      </fieldset>

      <fieldset className="space-y-2">
        <legend className="text-sm font-medium">{t("superAdmin.announce.where")}</legend>
        {[false, true].map((v) => (
          <label key={String(v)} className="flex min-h-9 items-center gap-2 text-sm">
            <input type="radio" name="announce-where" className="h-6 w-6 shrink-0 accent-primary" checked={some === v} onChange={() => setSome(v)} /> {t(v ? "superAdmin.announce.chosenSchools" : "superAdmin.announce.everySchool")}
          </label>
        ))}
        {some && <SchoolPicker chosen={chosen} onChange={setChosen} />}
      </fieldset>

      <div className="space-y-1">
        <Label htmlFor="announce-ends">{t("superAdmin.announce.ends")}</Label>
        <Input id="announce-ends" type="date" min={minDay} value={ends} onChange={(e) => setEnds(e.target.value)} className="w-full sm:w-52" />
        <p className="text-xs text-muted-foreground">{t("superAdmin.announce.endsHint")}</p>
      </div>

      <div>
        <label className="flex min-h-9 items-center gap-2 text-sm">
          <Checkbox checked={byEmail} disabled={!emailReady} onCheckedChange={(v) => setByEmail(v === true)} />
          <Mail className="h-4 w-4 text-muted-foreground" aria-hidden="true" /> {t("superAdmin.announce.byEmail")}
        </label>
        <p className="text-xs text-muted-foreground">{t(emailReady ? "superAdmin.announce.byEmailHint" : "superAdmin.announce.errors.email_not_ready")}</p>
      </div>

      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      <Button type="button" disabled={busy} onClick={check}>
        <Megaphone className="h-4 w-4" aria-hidden="true" /> {t("superAdmin.announce.send")}
      </Button>

      <AlertDialog open={asking} onOpenChange={(o) => !busy && setAsking(o)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("superAdmin.announce.askTitle")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t(`superAdmin.announce.to.${audience}`)} · {some ? t("superAdmin.announce.nSchools", { count: chosen.size }) : t("superAdmin.announce.everySchool")}. {t("superAdmin.announce.languages", { list: filled.map(([l]) => nameOf(l)).join(", ") })}. {t(byEmail ? "superAdmin.announce.askEmail" : "superAdmin.announce.askNoEmail")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>{t("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction disabled={busy} onClick={(e) => { e.preventDefault(); void send(); }}>
              {busy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />} {t("superAdmin.announce.send")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}

function SchoolPicker({ chosen, onChange }: { chosen: Set<string>; onChange: (v: Set<string>) => void }) {
  const [search, setSearch] = useState("");
  const q = useQuery({ queryKey: ["super-admin", "schools", "names"], queryFn: () => apiJson<{ id: string; name: string }[]>("/api/super-admin/schools") });
  if (q.data === undefined) return q.isError ? <LoadFailed onRetry={() => void q.refetch()} /> : <LoadingRows rows={2} />;
  const found = q.data.filter((s) => s.name.toLowerCase().includes(search.trim().toLowerCase())).sort((a, b) => a.name.localeCompare(b.name));
  return (
    <div className="space-y-2 rounded-lg border border-border p-3">
      <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder={t("superAdmin.announce.findSchool")} aria-label={t("superAdmin.announce.findSchool")} />
      <ul className="max-h-60 space-y-0.5 overflow-y-auto">
        {found.map((s) => (
          <li key={s.id}>
            <label className="flex min-h-9 items-center gap-2 text-sm">
              <Checkbox
                checked={chosen.has(s.id)}
                onCheckedChange={(v) => {
                  const next = new Set(chosen);
                  if (v === true) next.add(s.id);
                  else next.delete(s.id);
                  onChange(next);
                }}
              />
              <span className="min-w-0 break-words">{s.name}</span>
            </label>
          </li>
        ))}
      </ul>
      <p className="text-xs text-muted-foreground">{t("superAdmin.announce.nSchools", { count: chosen.size })}</p>
    </div>
  );
}
