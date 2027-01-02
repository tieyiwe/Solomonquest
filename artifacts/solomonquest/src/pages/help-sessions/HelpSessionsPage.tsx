import { useCallback, useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { CircleCheck, Clock, Handshake, ImagePlus, LifeBuoy, Loader2, Octagon, RefreshCw, ShieldCheck, X } from "lucide-react";
import { RoleLayout } from "@/components/layout/RoleLayout";
import PageHeader from "@/components/layout/PageHeader";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { shrinkImage } from "@/lib/imageShrink";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/contexts/AuthContext";
import { apiJson, ApiError } from "@/lib/apiClient";
import { backToMyself, helpError, isHelping, setHelpedSession, startHelping } from "@/lib/helpSession";
import { isInsideSchool } from "@/lib/viewOnly";
import { roleLabel } from "@/lib/roleHome";
import { t } from "@/i18n";
import { formatDateTime, formatTime } from "@/i18n/format";
import { AskedFor, answerHelper } from "@/components/help/AskedFor";
import { HelpLog } from "@/components/help/HelpLog";
import { HelpRules } from "@/components/help/HelpRules";
import { LiveScreen } from "@/components/help/LiveScreen";
import { stopHelp } from "@/components/help/HelpBar";
import { useLasting, useWatch, type HelpAction } from "@/components/help/useHelped";

interface Person { id: string; name: string; role: string; isOwner: boolean; avatarUrl: string | null; online: boolean }
interface HelpSession {
  id: string; kind: "request" | "offer"; status: "pending" | "accepted" | "active" | "ended"; iAmHelped: boolean; startedByMe: boolean;
  category: string | null; topic: string | null; shots: number; outcome: "solved" | "pending" | null; mayMark: boolean; other: Person | null; createdAt: string; startedAt: string | null; expiresAt: string; endedAt: string | null; endedReason: string | null;
}
interface List { enabled: boolean; /** Seen through View as or Test Mode, by whom: the page can only be looked at. */ viewAs?: "admin" | "super_admin"; canOffer: boolean; areas: Record<string, string>; sessions: HelpSession[] }
const KEY = ["help-sessions"];
/** Same list as the API (HELP_CATEGORIES). */
const CATEGORIES = ["courses", "assignments", "grades", "schedule", "payments", "messages", "account", "people", "school_setup", "technical", "other"];
const STAFF_ONLY = ["people", "school_setup"];
const MAX_SHOTS = 3;
const MAX_SHOT_BYTES = 440_000;

const base64 = async (b: Blob): Promise<string> => {
  const bytes = new Uint8Array(await b.arrayBuffer());
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
};
/** A phone screenshot as a small picture: still readable, never more than MAX_SHOT_BYTES. */
async function small(file: File): Promise<Blob | null> {
  for (const [maxSide, quality] of [[1600, 0.8], [1280, 0.7], [960, 0.6], [720, 0.5]]) {
    const out = await shrinkImage(file, { maxSide, quality, keepUnderBytes: MAX_SHOT_BYTES, webp: true });
    if (out.size <= MAX_SHOT_BYTES && ["image/jpeg", "image/png", "image/webp"].includes(out.type)) return out;
  }
  return null;
}

const said = (err: unknown) => helpError(err instanceof ApiError ? (err.body as { code?: string } | null)?.code : undefined) ?? (err as Error).message;
const initials = (n: string) => n.split(/\s+/).map((w) => w[0]).slice(0, 2).join("").toUpperCase();
const roleOf = (p: Person) => (p.isOwner ? t("superAdmin.assist.live.owner") : roleLabel(p.role));

function Face({ p }: { p: Person }) {
  return (
    <span className="flex min-w-0 items-center gap-3">
      <span className="relative shrink-0">
        <Avatar><AvatarImage src={p.avatarUrl ?? undefined} /><AvatarFallback>{initials(p.name)}</AvatarFallback></Avatar>
        {p.online ? <span className="absolute bottom-0 right-0 h-2.5 w-2.5 rounded-full border-2 border-card bg-success" title={t("helpSessions.online")} /> : null}
      </span>
      <span className="min-w-0 text-left">
        <span className="block truncate text-sm font-medium text-foreground">{p.name}</span>
        <span className="block truncate text-xs text-muted-foreground">{roleOf(p)}{p.online ? ` · ${t("helpSessions.online")}` : ""}</span>
      </span>
    </span>
  );
}

function Actions({ actions }: { actions: HelpAction[] }) {
  return (
    <div>
      <h3 className="text-sm font-semibold">{t("helpSessions.live.changes")}</h3>
      <p className="text-xs text-muted-foreground">{t("helpSessions.live.changesAbout")}</p>
      {actions.length ? (
        <ul className="mt-2 max-h-72 divide-y divide-border overflow-y-auto" data-testid="help-actions">
          {actions.map((a) => (
            <li key={a.id} className="flex justify-between gap-3 py-2 text-sm">
              <span className="min-w-0">{t(`superAdmin.assist.areas.${a.area}`)}: {t(`superAdmin.assist.verbs.${a.verb}`)}{a.failed ? <span className="block text-xs text-destructive">{t("helpSessions.live.failed")}</span> : null}</span>
              <span className="shrink-0 text-xs text-muted-foreground">{formatTime(a.at)}</span>
            </li>
          ))}
        </ul>
      ) : <p className="mt-2 text-sm text-muted-foreground">{t("helpSessions.live.noChanges")}</p>}
    </div>
  );
}

/** What it's about: the category, the note and its pictures. */
function About({ s }: { s: HelpSession }) {
  const { data } = useQuery({ queryKey: ["help-shots", s.id], queryFn: () => apiJson<{ id: number; mime: string; body: string }[]>(`/api/help/sessions/${s.id}/shots`), enabled: s.shots > 0, staleTime: Infinity, gcTime: 0 });
  if (!s.topic && !s.category) return null;
  return (
    <div className="space-y-2 rounded-lg bg-muted p-3" data-testid="help-about">
      {s.category ? <Badge variant="secondary">{t(`helpSessions.categories.${s.category}`)}</Badge> : null}
      {s.topic ? <p className="whitespace-pre-line break-words text-sm">{s.topic}</p> : null}
      {data?.length ? (
        <ul className="flex flex-wrap gap-2">
          {data.map((x, i) => <li key={x.id}><Shot src={`data:${x.mime};base64,${x.body}`} label={t("helpSessions.shots.open", { number: i + 1 })} /></li>)}
        </ul>
      ) : null}
    </div>
  );
}

function Shot({ src, label }: { src: string; label: string }) {
  return (
    <Dialog>
      <DialogTrigger asChild><button type="button" data-testid="help-shot" aria-label={label} className="block overflow-hidden rounded-md border border-border"><img src={src} alt="" className="h-20 w-20 object-cover" /></button></DialogTrigger>
      <DialogContent className="max-h-[90dvh] max-w-3xl overflow-y-auto"><DialogHeader><DialogTitle>{label}</DialogTitle></DialogHeader><img src={src} alt={label} className="h-auto w-full rounded-md" /></DialogContent>
    </Dialog>
  );
}

/** After a session: solved, or still to be sorted out. */
function Outcome({ s, reload, again }: { s: HelpSession; reload: () => void; again?: () => void }) {
  const [busy, setBusy] = useState(false);
  const mark = async (outcome: "solved" | "pending") => {
    setBusy(true);
    try {
      await apiJson(`/api/help/sessions/${s.id}/outcome`, { method: "POST", json: { outcome } });
      if (outcome === "solved") toast.success(t("helpSessions.outcome.thanks"));
    } catch (err) {
      toast.error(said(err));
    }
    setBusy(false);
    reload();
  };
  if (!s.startedAt || !s.mayMark) return null;
  return (
    <div className="flex flex-wrap gap-2">
      {s.outcome !== "solved" ? <Button size="sm" disabled={busy} onClick={() => void mark("solved")} data-testid="help-solved"><CircleCheck size={16} aria-hidden="true" /> {t("helpSessions.outcome.markSolved")}</Button> : null}
      {s.outcome !== "pending" ? <Button size="sm" variant="outline" disabled={busy} onClick={() => void mark("pending")} data-testid="help-still-open"><Clock size={16} aria-hidden="true" /> {t("helpSessions.outcome.markPending")}</Button> : null}
      {s.outcome === "pending" && s.iAmHelped && again ? <Button size="sm" variant="outline" onClick={again} data-testid="help-again">{t("helpSessions.outcome.again")}</Button> : null}
    </div>
  );
}

/** Being helped: the code, then the helper's screen live. */
function BeingHelped({ s, reload }: { s: HelpSession; reload: () => void }) {
  const name = s.other?.name ?? "";
  const [code, setCode] = useState<{ code: string; expiresAt: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const { watch, offline, refresh } = useWatch(s.id, s.status === "active");
  const status = watch?.status ?? s.status;
  const noPicture = useLasting(watch?.status === "active" && watch.picture === false);
  useEffect(() => {
    // Accepted → active → over: the list (and this page) follow.
    if (watch && watch.status !== s.status) reload();
  }, [watch, s.status, reload]);
  const show = async () => {
    setBusy(true);
    try {
      setCode(await apiJson(`/api/help/sessions/${s.id}/code`, { method: "POST", json: {} }));
      setHelpedSession(s.id);
    } catch (err) {
      toast.error(said(err));
      reload();
    } finally {
      setBusy(false);
    }
  };
  const stop = async () => {
    setBusy(true);
    await stopHelp(s.id);
    setBusy(false);
    reload();
  };

  if (status === "accepted") {
    return (
      <Card data-testid="help-code-card">
        <CardHeader><CardTitle className="text-lg">{t("helpSessions.code.title", { name })}</CardTitle></CardHeader>
        <CardContent className="space-y-4">
          {s.other ? <Face p={s.other} /> : null}
          <p className="text-sm text-muted-foreground">{t("helpSessions.code.about", { name })}</p>
          {code ? (
            <div className="rounded-xl bg-muted p-4 text-center" data-help-private>
              <p className="font-mono text-4xl font-semibold tracking-[0.25em]" data-testid="help-code">{code.code}</p>
              <p className="mt-2 text-xs text-muted-foreground">{t("helpSessions.code.until", { time: formatTime(code.expiresAt) })}</p>
            </div>
          ) : null}
          <p className="flex items-start gap-2 text-xs text-muted-foreground"><ShieldCheck size={14} className="mt-0.5 shrink-0" aria-hidden="true" /> {t("helpSessions.code.warning", { name })}</p>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <Button variant="outline" disabled={busy} onClick={() => void stop()}>{t("helpSessions.cancel")}</Button>
            <Button disabled={busy} onClick={() => void show()} data-testid="help-show-code">{code ? <><RefreshCw size={16} aria-hidden="true" /> {t("helpSessions.code.again")}</> : t("helpSessions.code.show")}</Button>
          </div>
        </CardContent>
      </Card>
    );
  }
  const allowed = (watch?.grants ?? []).filter((g) => g.status === "allowed");
  return (
    <Card data-testid="help-live">
      <CardHeader className="flex-col gap-3 space-y-0 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <CardTitle className="text-lg">{t("helpSessions.helped.bar", { name })}</CardTitle>
          <p className="mt-1 text-sm text-muted-foreground">{t("helpSessions.live.about", { time: formatTime(watch?.expiresAt ?? s.expiresAt) })}</p>
        </div>
        <Button variant="destructive" disabled={busy} onClick={() => void stop()} data-testid="help-stop" className="w-full sm:w-auto"><Octagon size={16} aria-hidden="true" /> {t("helpSessions.stop")}</Button>
      </CardHeader>
      <CardContent className="space-y-5">
        <AskedFor id={s.id} name={name} grants={watch?.grants ?? []} onAnswered={refresh} />
        {offline ? <p role="status" className="rounded-lg bg-warning/10 p-3 text-sm">{t("helpSessions.live.offline")}</p> : watch && !watch.helperHere ? <p role="status" className="rounded-lg bg-muted p-3 text-sm">{t("helpSessions.live.away", { name })}</p> : noPicture ? <p role="status" data-testid="help-no-picture" className="rounded-lg bg-warning/10 p-3 text-sm">{t("helpSessions.live.noPicture", { name })}</p> : null}
        <LiveScreen frames={watch?.frames ?? []} />
        {allowed.length ? (
          <div>
            <h3 className="text-sm font-semibold">{t("helpSessions.live.allowed")}</h3>
            <ul className="mt-2 flex flex-wrap gap-2">
              {allowed.map((g) => (
                <li key={g.area}><Button size="sm" variant="outline" data-testid={`help-take-back-${g.area}`} onClick={async () => { await answerHelper(s.id, g.area, false); refresh(); }}>{t(`helpSessions.areas.${g.area}.name`)} · {t("helpSessions.live.takeBack")}</Button></li>
              ))}
            </ul>
          </div>
        ) : null}
        <Actions actions={watch?.actions ?? []} />
      </CardContent>
    </Card>
  );
}

/** Helping: type the code the other person reads out. */
function EnterCode({ s, reload }: { s: HelpSession; reload: () => void }) {
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const name = s.other?.name ?? "";
  const enter = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await apiJson<{ token: string }>(`/api/help/sessions/${s.id}/enter`, { method: "POST", json: { code } });
      startHelping({ id: s.id, token: r.token, name }, s.other?.role);
      return;
    } catch (err) {
      setError(said(err));
      setCode("");
      if (err instanceof ApiError && err.status !== 400) reload();
    }
    setBusy(false);
  };
  return (
    <Card data-testid="help-enter-card">
      <CardHeader><CardTitle className="text-lg">{t("helpSessions.enter.title", { name })}</CardTitle></CardHeader>
      <CardContent className="space-y-4">
        {s.other ? <Face p={s.other} /> : null}
        <About s={s} />
        <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); void enter(); }}>
          <div className="space-y-1.5">
            <Label htmlFor="help-code">{t("helpSessions.enter.label", { name })}</Label>
            <Input id="help-code" data-testid="help-code-input" inputMode="numeric" autoComplete="off" maxLength={7} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))} placeholder="000000" className="h-14 text-center font-mono text-2xl tracking-[0.25em]" aria-invalid={!!error} aria-describedby={error ? "help-code-error" : undefined} />
            {error ? <p id="help-code-error" role="alert" className="text-sm text-destructive">{error}</p> : null}
          </div>
          <p className="text-xs text-muted-foreground">{t("helpSessions.enter.about", { name })}</p>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <Button type="button" variant="outline" disabled={busy} onClick={async () => { await stopHelp(s.id); reload(); }}>{t("helpSessions.cancel")}</Button>
            <Button type="submit" disabled={busy || code.length !== 6} data-testid="help-enter">{busy ? <Loader2 size={16} className="animate-spin" aria-hidden="true" /> : null} {t("helpSessions.enter.go")}</Button>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}

function Pending({ s, reload }: { s: HelpSession; reload: () => void }) {
  const [busy, setBusy] = useState(false);
  const name = s.other?.name ?? "";
  const act = async (what: "accept" | "stop") => {
    setBusy(true);
    try {
      await apiJson(`/api/help/sessions/${s.id}/${what}`, { method: "POST", json: {} });
    } catch (err) {
      toast.error(said(err));
    }
    setBusy(false);
    reload();
  };
  const what = s.startedByMe ? (s.kind === "request" ? "youAsked" : "youOffered") : s.kind === "request" ? "theyAsk" : "theyOffer";
  return (
    <Card data-testid="help-pending" data-mine={s.startedByMe || undefined}>
      <CardContent className="space-y-3 pt-6">
        {s.other ? <Face p={s.other} /> : null}
        <p className="text-sm">{t(`helpSessions.pending.${what}`, { name })}</p>
        <About s={s} />
        {s.startedByMe ? (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="flex items-center gap-2 text-xs text-muted-foreground"><Loader2 size={14} className="animate-spin" aria-hidden="true" /> {t("helpSessions.pending.waiting", { time: formatTime(s.expiresAt) })}</span>
            <Button size="sm" variant="outline" disabled={busy} onClick={() => void act("stop")}>{t("helpSessions.cancel")}</Button>
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-2">
            <Button variant="outline" disabled={busy} onClick={() => void act("stop")} data-testid="help-decline">{t("helpSessions.pending.decline")}</Button>
            <Button disabled={busy} onClick={() => void act("accept")} data-testid="help-accept">{t("helpSessions.pending.accept")}</Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

interface Draft { person: string | null; category: string; topic: string }

function Start({ canOffer, reload, staff, draft }: { canOffer: boolean; reload: () => void; staff: boolean; draft: Draft | null }) {
  const [kind, setKind] = useState<"request" | "offer">("request");
  const [person, setPerson] = useState<string | null>(draft?.person ?? null);
  const [topic, setTopic] = useState(draft?.topic ?? "");
  const [category, setCategory] = useState(draft?.category ?? "");
  const [shots, setShots] = useState<{ body: string; type: string }[]>([]);
  const [reading, setReading] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const { data: people, isError, refetch } = useQuery({ queryKey: ["help-people", kind], queryFn: () => apiJson<Person[]>(`/api/help/people?kind=${kind}`), staleTime: 30_000 });
  const add = async (files: File[]) => {
    setReading(true);
    const room = files.slice(0, MAX_SHOTS - shots.length);
    const got: { body: string; type: string }[] = [];
    for (const f of room) {
      const b = f.type.startsWith("image/") ? await small(f).catch(() => null) : null;
      if (b) got.push({ body: await base64(b), type: b.type });
      else toast.error(t("helpSessions.shots.bad", { name: f.name }));
    }
    setShots((s) => [...s, ...got].slice(0, MAX_SHOTS));
    setReading(false);
  };
  const ready = !!person && !reading && (kind === "offer" || (!!category && !!topic.trim()));
  const send = async () => {
    if (!person) return;
    setBusy(true);
    try {
      await apiJson("/api/help/sessions", { method: "POST", json: { kind, personId: person, topic, ...(kind === "request" ? { category, shots: shots.map((x) => x.body) } : {}) } });
      toast.success(t("helpSessions.start.sent"));
      setPerson(null);
      setTopic("");
      setCategory("");
      setShots([]);
    } catch (err) {
      toast.error(said(err));
    }
    setBusy(false);
    reload();
  };
  return (
    <Card data-testid="help-start">
      <CardHeader>
        <CardTitle className="text-lg">{t(kind === "request" ? "helpSessions.start.ask" : "helpSessions.start.offer")}</CardTitle>
        <p className="text-sm text-muted-foreground">{t(kind === "request" ? "helpSessions.start.askAbout" : "helpSessions.start.offerAbout")}</p>
      </CardHeader>
      <CardContent className="space-y-4">
        {canOffer ? (
          <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,7.5rem),1fr))] gap-1 rounded-lg bg-muted p-1" role="group" aria-label={t("helpSessions.title")}>
            {(["request", "offer"] as const).map((k) => (
              <button key={k} type="button" aria-pressed={kind === k} data-testid={`help-kind-${k}`} onClick={() => { setKind(k); setPerson(null); }} className={`min-h-11 rounded-md px-3 text-sm font-medium ${kind === k ? "bg-card text-foreground shadow-sm" : "text-muted-foreground"}`}>{t(k === "request" ? "helpSessions.start.ask" : "helpSessions.start.offer")}</button>
            ))}
          </div>
        ) : null}
        {isError && !people ? <p role="alert" className="text-sm text-destructive">{t("helpSessions.loadFailed")} <button type="button" className="underline" onClick={() => void refetch()}>{t("helpSessions.tryAgain")}</button></p>
          : !people ? <Skeleton className="h-32 w-full" />
          : !people.length ? <p className="text-sm text-muted-foreground">{t("helpSessions.start.nobody")}</p>
          : (
            <div className="max-h-72 space-y-1 overflow-y-auto" role="radiogroup" aria-label={t("helpSessions.start.who")}>
              {people.map((p) => (
                <button key={p.id} type="button" role="radio" aria-checked={person === p.id} data-testid={`help-person-${p.id}`} onClick={() => setPerson(p.id)} className={`flex w-full items-center rounded-lg border p-2.5 ${person === p.id ? "border-primary bg-primary/5" : "border-transparent hover:bg-muted"}`}><Face p={p} /></button>
              ))}
            </div>
          )}
        {kind === "request" ? (
          <div className="space-y-1.5">
            <Label htmlFor="help-category">{t("helpSessions.start.category")}</Label>
            <Select value={category} onValueChange={setCategory}>
              <SelectTrigger id="help-category" data-testid="help-category"><SelectValue placeholder={t("helpSessions.start.choose")} /></SelectTrigger>
              <SelectContent>{CATEGORIES.filter((c) => staff || !STAFF_ONLY.includes(c)).map((c) => <SelectItem key={c} value={c}>{t(`helpSessions.categories.${c}`)}</SelectItem>)}</SelectContent>
            </Select>
          </div>
        ) : null}
        <div className="space-y-1.5">
          <Label htmlFor="help-topic">{t(kind === "request" ? "helpSessions.start.describe" : "helpSessions.start.topic")}</Label>
          <Textarea id="help-topic" data-testid="help-topic" rows={3} maxLength={300} value={topic} onChange={(e) => setTopic(e.target.value)} placeholder={t("helpSessions.start.topicHint")} />
        </div>
        {kind === "request" ? (
          <div className="space-y-2" onPaste={(e) => { const f = [...e.clipboardData.files]; if (f.length) void add(f); }}>
            {shots.length ? (
              <ul className="flex flex-wrap gap-2">
                {shots.map((x, i) => (
                  <li key={i} className="relative">
                    <img src={`data:${x.type};base64,${x.body}`} alt={t("helpSessions.shots.open", { number: i + 1 })} className="h-20 w-20 rounded-md border border-border object-cover" />
                    <button type="button" aria-label={t("helpSessions.shots.remove", { number: i + 1 })} onClick={() => setShots(shots.filter((_, j) => j !== i))} className="absolute right-0 top-0 flex h-9 w-9 items-center justify-center rounded-bl-md bg-card/90 text-foreground"><X size={16} aria-hidden="true" /></button>
                  </li>
                ))}
              </ul>
            ) : null}
            <input ref={picker} type="file" accept="image/png,image/jpeg,image/webp" multiple className="hidden" data-testid="help-file" onChange={(e) => { const f = [...(e.target.files ?? [])]; e.target.value = ""; if (f.length) void add(f); }} />
            {shots.length < MAX_SHOTS ? <Button type="button" variant="outline" disabled={reading} onClick={() => picker.current?.click()} data-testid="help-attach">{reading ? <Loader2 size={16} className="animate-spin" aria-hidden="true" /> : <ImagePlus size={16} aria-hidden="true" />} {t("helpSessions.shots.add")}</Button> : null}
            <p className="text-xs text-muted-foreground">{t("helpSessions.shots.about")}</p>
          </div>
        ) : null}
        <Button className="w-full" disabled={!ready || busy} onClick={() => void send()} data-testid="help-send"><Handshake size={16} aria-hidden="true" /> {t(kind === "request" ? "helpSessions.start.sendAsk" : "helpSessions.start.sendOffer")}</Button>
      </CardContent>
    </Card>
  );
}

function Past({ s, reload, again }: { s: HelpSession; reload: () => void; again: () => void }) {
  const [open, setOpen] = useState(false);
  const { data } = useQuery({ queryKey: ["help-past", s.id], queryFn: () => apiJson<HelpAction[]>(`/api/help/sessions/${s.id}/actions`), enabled: open });
  const ran = !!s.startedAt;
  return (
    <li className="py-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        {s.other ? <Face p={s.other} /> : <span />}
        {s.startedAt && s.outcome ? <Badge variant={s.outcome === "solved" ? "default" : "secondary"} data-testid={`help-outcome-${s.outcome}`}>{t(`helpSessions.outcome.${s.outcome}`)}</Badge>
          : <Badge variant="secondary">{s.startedAt ? t("helpSessions.outcome.unmarked") : t(`helpSessions.ended.${s.endedReason ?? "stopped"}`)}</Badge>}
      </div>
      <p className="mt-1 text-xs text-muted-foreground">{t(s.iAmHelped ? "helpSessions.past.helped" : "helpSessions.past.helping")} · {s.startedByMe ? t(s.kind === "request" ? "helpSessions.log.youAsked" : "helpSessions.log.youOffered") : t(s.kind === "request" ? "helpSessions.log.asked" : "helpSessions.log.offered", { name: s.other?.name ?? "" })} · {formatDateTime(s.createdAt)}{s.category ? ` · ${t(`helpSessions.categories.${s.category}`)}` : ""}</p>
      {s.topic ? <p className="mt-1 line-clamp-2 break-words text-sm">{s.topic}</p> : null}
      <div className="mt-2"><Outcome s={s} reload={reload} again={again} /></div>
      {ran ? <button type="button" className="mt-1 text-xs font-medium text-primary underline-offset-2 hover:underline max-sm:min-h-10" onClick={() => setOpen(!open)} aria-expanded={open}>{t("helpSessions.live.changes")}</button> : null}
      {open && data ? <div className="mt-2"><Actions actions={data} /></div> : null}
    </li>
  );
}

export default function HelpSessionsPage() {
  const { user } = useAuth();
  const qc = useQueryClient();
  // A super admin inside the school reads its log and rules; asking is for the school's own people.
  const visiting = isInsideSchool() && !isHelping();
  const { data, error, refetch } = useQuery({
    queryKey: KEY,
    queryFn: () => apiJson<List>("/api/help/sessions"),
    enabled: !isHelping() && !visiting,
    // Quick while someone waits for an answer or a code, slow otherwise; never in the background.
    refetchInterval: (q) => {
      const l = (q.state.data as List | undefined)?.sessions ?? [];
      return l.some((s) => s.status === "pending" || s.status === "accepted") ? 3000 : 20_000;
    },
  });
  const reload = useCallback(() => {
    void qc.invalidateQueries({ queryKey: KEY });
    void qc.invalidateQueries({ queryKey: ["help-log"] });
  }, [qc]);
  const open = data?.sessions.filter((s) => s.status !== "ended") ?? [];
  const past = data?.sessions.filter((s) => s.status === "ended") ?? [];
  // The session that just ended asks its question at the top.
  const last = past.find((s) => s.startedAt && !s.outcome && s.endedAt && Date.now() - Date.parse(s.endedAt) < 86_400_000);
  const [draft, setDraft] = useState<{ n: number; v: Draft } | null>(null);
  const again = (s: HelpSession) => {
    setDraft({ n: Date.now(), v: { person: s.other?.id ?? null, category: s.category ?? "", topic: s.topic ?? "" } });
    setTimeout(() => document.getElementById("help-start")?.scrollIntoView({ behavior: "smooth", block: "start" }), 50);
  };
  const running = open.find((s) => s.iAmHelped && s.status === "active");
  useEffect(() => {
    if (running) setHelpedSession(running.id);
  }, [running?.id]);

  if (isHelping()) {
    // This page is the helper's own business, not the other person's.
    return <RoleLayout><p className="p-6 text-sm">{t("helpSessions.error.never")} <button type="button" className="underline" onClick={backToMyself}>{t("helpSessions.helper.leave")}</button></p></RoleLayout>;
  }
  return (
    <RoleLayout>
      <div className="mx-auto w-full max-w-3xl space-y-6 sq-wrap-buttons">
        <PageHeader title={t("helpSessions.title")} description={t("helpSessions.about")} className="mb-0 pb-6" />
        {error ? <Card><CardContent className="space-y-3 pt-6"><p role="alert" className="text-sm">{helpError(((error as ApiError).body as { code?: string } | null)?.code) ?? t("helpSessions.loadFailed")}</p><Button variant="outline" onClick={() => void refetch()}>{t("helpSessions.tryAgain")}</Button></CardContent></Card> : null}
        {!data && !error && !visiting ? <Skeleton className="h-64 w-full" /> : null}
        {open.map((s) =>
          s.status === "pending" ? <Pending key={s.id} s={s} reload={reload} />
          : s.iAmHelped ? <BeingHelped key={s.id} s={s} reload={reload} />
          : s.status === "accepted" ? <EnterCode key={s.id} s={s} reload={reload} />
          : (
            // Running, but this tab lost its token (closed or reloaded elsewhere): it can only be ended.
            <Card key={s.id}><CardContent className="space-y-3 pt-6">{s.other ? <Face p={s.other} /> : null}<p className="text-sm">{t("helpSessions.elsewhere", { name: s.other?.name ?? "" })}</p><Button variant="outline" data-testid="help-end" onClick={async () => { await stopHelp(s.id); reload(); }}>{t("helpSessions.stop")}</Button></CardContent></Card>
          ))}
        {last && !open.length ? (
          <Card data-testid="help-finished">
            <CardContent className="space-y-3 pt-6">
              <p className="text-base font-medium">{t("helpSessions.outcome.question")}</p>
              {last.other ? <Face p={last.other} /> : null}
              <Outcome s={last} reload={reload} />
            </CardContent>
          </Card>
        ) : null}
        {data && !data.enabled ? <Card><CardContent className="flex items-start gap-3 pt-6 text-sm"><LifeBuoy size={18} className="mt-0.5 shrink-0 text-muted-foreground" aria-hidden="true" /><p>{t("helpSessions.error.off")}</p></CardContent></Card> : null}
        {data?.viewAs ? <Card data-testid="help-view-as"><CardContent className="flex items-start gap-3 pt-6 text-sm"><LifeBuoy size={18} className="mt-0.5 shrink-0 text-muted-foreground" aria-hidden="true" /><p>{t("helpSessions.error.viewAs")}</p></CardContent></Card> : null}
        {data?.enabled && !data.viewAs && !open.some((s) => s.status !== "pending") ? <div id="help-start" className="scroll-mt-20"><Start key={draft?.n ?? 0} canOffer={data.canOffer} staff={user?.role === "admin" || user?.role === "staff"} draft={draft?.v ?? null} reload={reload} /></div> : null}
        {visiting || (user?.role === "admin" && data && data.viewAs !== "admin") ? <><HelpLog /><HelpRules /></> : null}
        {past.length ? <Card><CardHeader><CardTitle className="text-lg">{t("helpSessions.past.title")}</CardTitle></CardHeader><CardContent><ul className="divide-y divide-border">{past.map((s) => <Past key={s.id} s={s} reload={reload} again={() => again(s)} />)}</ul></CardContent></Card> : null}
      </div>
    </RoleLayout>
  );
}
