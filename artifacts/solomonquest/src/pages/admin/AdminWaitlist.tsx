import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Download, Loader2, Mail, Search, Send, Trash2, Users } from "lucide-react";
import { toast } from "sonner";
import { AdminLayout } from "@/components/layout/AdminLayout";
import { BackLink } from "@/components/layout/BackLink";
import { LoadFailed } from "@/components/common/States";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { api } from "@/lib/admissions";
import { downloadCsv } from "@/lib/csv";
import { openingShort, WAITLIST_KEY, type WaitlistPerson, type WaitlistResponse } from "@/lib/waitlist";
import { getLocale, t } from "@/i18n";

type Words = { title: string | null; message: string | null; emailSubject: string | null; emailMessage: string | null };
interface TextResponse { text: Words; standard: { emailSubject: string; emailMessage: string }; limits: Record<keyof Words, number> }

const programOf = (p: WaitlistPerson) => p.programName ?? t("waitlist.admin.anyProgram");
const PAGE = 100;

function PeopleList() {
  const queryClient = useQueryClient();
  const { data, isLoading, isError, refetch } = useQuery<WaitlistResponse>({ queryKey: WAITLIST_KEY, queryFn: () => api<WaitlistResponse>("/admissions/waitlist") });
  const [show, setShow] = useState<"waiting" | "informed" | "all">("waiting");
  const [search, setSearch] = useState("");
  const [program, setProgram] = useState("");
  const [shown, setShown] = useState(PAGE);
  const [removing, setRemoving] = useState<WaitlistPerson | null>(null);

  const people = data?.people ?? [];
  const programs = useMemo(() => [...new Map(people.map((p) => [p.programId ?? "any", programOf(p)])).entries()].sort((a, b) => a[1].localeCompare(b[1])), [people]);
  // The last person of the chosen program is gone, and with them the choice.
  const only = programs.some(([id]) => id === program) ? program : "";
  const list = people.filter((p) =>
    (show === "all" || (show === "informed") === !!p.informedAt) &&
    (!only || (p.programId ?? "any") === only) &&
    `${p.name} ${p.email}`.toLowerCase().includes(search.trim().toLowerCase()));

  const status = (p: WaitlistPerson) => (p.informedAt ? t("waitlist.admin.informed") : p.failed ? t("waitlist.admin.failed") : t("waitlist.admin.waiting"));
  // Dates as text a spreadsheet can sort, on this device's clock.
  const stamp = (iso: string | null) => { if (!iso) return ""; const d = new Date(iso); const z = (n: number) => String(n).padStart(2, "0"); return `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())} ${z(d.getHours())}:${z(d.getMinutes())}`; };
  const exportList = () => downloadCsv(`waiting-list-${stamp(new Date().toISOString()).slice(0, 10)}.csv`, [
    ["name", "email", "program", "joined", "informed", "status"].map((k) => t(`waitlist.admin.col.${k}`)),
    ...list.map((p) => [p.name, p.email, programOf(p), stamp(p.joinedAt), stamp(p.informedAt), status(p)]),
  ]);

  const remove = async () => {
    const p = removing;
    setRemoving(null);
    if (!p) return;
    try {
      await api(`/admissions/waitlist/${p.id}`, { method: "DELETE" });
      toast.success(t("waitlist.admin.removed", { name: p.name }));
    } catch (err) {
      toast.error((err as Error).message || t("waitlist.admin.removeFailed"));
    }
    void queryClient.invalidateQueries({ queryKey: WAITLIST_KEY });
  };

  if (isLoading) return <Skeleton className="h-64 w-full" />;
  // Read once stays on the page when reading it again fails.
  if (!data) return isError ? <LoadFailed onRetry={() => void refetch()} /> : <Skeleton className="h-64 w-full" />;
  if (!data.available) return <Card><CardContent className="p-6 text-sm text-muted-foreground">{t("waitlist.admin.setup")}</CardContent></Card>;
  if (!people.length) return (
    <Card>
      <CardContent className="flex flex-col items-center px-6 py-16 text-center">
        <Users className="mb-3 h-8 w-8 text-muted-foreground/50" aria-hidden="true" />
        <p className="font-serif text-xl font-semibold">{t("waitlist.admin.emptyTitle")}</p>
        <p className="mt-1 max-w-md text-sm text-muted-foreground">{t("waitlist.admin.emptyBody")}</p>
      </CardContent>
    </Card>
  );

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        {(["waiting", "informed", "all"] as const).map((k) => (
          <Button key={k} type="button" size="sm" variant={show === k ? "default" : "outline"} aria-pressed={show === k} onClick={() => { setShow(k); setShown(PAGE); }}>
            {t(`waitlist.admin.filter.${k}`)} <span className="ml-1.5 tabular-nums opacity-75">{people.filter((p) => k === "all" || (k === "informed") === !!p.informedAt).length}</span>
          </Button>
        ))}
        <Button type="button" size="sm" variant="outline" className="sm:ml-auto" onClick={exportList} disabled={!list.length} data-testid="waitlist-export">
          <Download className="mr-2 h-4 w-4" aria-hidden="true" />{t("waitlist.admin.export")}
        </Button>
      </div>
      <div className="flex flex-wrap gap-2">
        <div className="relative min-w-0 flex-1 basis-56">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
          <Input className="pl-9" value={search} onChange={(e) => setSearch(e.target.value)} placeholder={t("waitlist.admin.search")} aria-label={t("waitlist.admin.search")} />
        </div>
        {programs.length > 1 && (
          <select className="h-10 min-w-0 max-w-full flex-1 basis-48 rounded-md border border-input bg-background px-2 text-sm sm:flex-none" aria-label={t("waitlist.admin.col.program")} value={only} onChange={(e) => setProgram(e.target.value)}>
            <option value="">{t("waitlist.admin.everyProgram")}</option>
            {programs.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
          </select>
        )}
      </div>
      <Card className="overflow-hidden border-0 shadow-sm">
        <CardContent className="p-0">
          {!list.length ? <p className="p-8 text-center text-sm text-muted-foreground">{t("waitlist.admin.none")}</p> : (
            <ul className="divide-y divide-border/70" data-testid="waitlist-people">
              {list.slice(0, shown).map((p) => (
                <li key={p.id} className="flex items-start gap-3 px-4 py-3">
                  <div className="grid min-w-0 flex-1 gap-x-4 gap-y-1 md:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_minmax(0,1.2fr)]">
                    <div className="min-w-0">
                      <p className="break-words font-medium text-foreground">{p.name}</p>
                      <a href={`mailto:${p.email}`} className="inline-flex max-w-full items-center gap-1.5 text-sm text-primary hover:underline"><Mail className="h-3.5 w-3.5 shrink-0" aria-hidden="true" /><span className="min-w-0 break-all">{p.email}</span></a>
                    </div>
                    <p className="min-w-0 break-words text-sm text-muted-foreground">{programOf(p)}</p>
                    <div className="text-xs text-muted-foreground">
                      <p>{t("waitlist.admin.joinedAt", { when: openingShort(p.joinedAt) })}</p>
                      {p.informedAt ? <p className="text-success">{t("waitlist.admin.informedAt", { when: openingShort(p.informedAt) })}</p>
                        : p.failed ? <Badge variant="outline" className="mt-1 whitespace-normal border-destructive/40 text-destructive">{t("waitlist.admin.failed")}</Badge> : null}
                    </div>
                  </div>
                  <Button type="button" variant="ghost" size="icon" className="h-9 w-9 shrink-0 text-destructive" aria-label={t("waitlist.admin.remove", { name: p.name })} onClick={() => setRemoving(p)}><Trash2 className="h-4 w-4" /></Button>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
      {list.length > shown && <Button type="button" variant="outline" onClick={() => setShown((n) => n + PAGE)}>{t("waitlist.admin.more")}</Button>}
      <p className="text-xs text-muted-foreground">{t("waitlist.admin.keep")}</p>

      <AlertDialog open={!!removing} onOpenChange={(v) => !v && setRemoving(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("waitlist.admin.removeTitle", { name: removing?.name ?? "" })}</AlertDialogTitle>
            <AlertDialogDescription>{t("waitlist.admin.removeBody")}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction onClick={() => void remove()}>{t("waitlist.admin.removeConfirm")}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

function Messages() {
  const { data, isLoading, isError, refetch } = useQuery<TextResponse>({ queryKey: [...WAITLIST_KEY, "text", getLocale()], queryFn: () => api<TextResponse>(`/admissions/waitlist/text?locale=${getLocale()}`) });
  if (isLoading) return <Skeleton className="h-64 w-full" />;
  // What is being typed stays when a refresh fails.
  if (!data) return isError ? <LoadFailed onRetry={() => void refetch()} /> : <Skeleton className="h-64 w-full" />;
  return <MessagesForm data={data} onSaved={() => void refetch()} />;
}

function MessagesForm({ data, onSaved }: { data: TextResponse; onSaved: () => void }) {
  // {schoolName} and {programName}: the page fills them in for each visitor.
  const standard: Record<keyof Words, string> = {
    title: t("waitlist.form.title"),
    message: t("waitlist.form.lead", { school: "{schoolName}" }),
    ...data.standard,
  };
  const start = (w: Words) => ({ title: w.title ?? standard.title, message: w.message ?? standard.message, emailSubject: w.emailSubject ?? standard.emailSubject, emailMessage: w.emailMessage ?? standard.emailMessage });
  const [w, setW] = useState(() => start(data.text));
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [preview, setPreview] = useState<{ subject: string; html: string } | null>(null);
  const [previewFailed, setPreviewFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const seq = useRef(0);
  const own = (Object.keys(standard) as (keyof Words)[]).some((k) => w[k].trim() && w[k].trim() !== standard[k]);
  // Unchanged is saved as "standard": visitors then keep reading it in their own language.
  const body = JSON.stringify(Object.fromEntries((Object.keys(standard) as (keyof Words)[]).map((k) => [k, w[k].trim() && w[k].trim() !== standard[k] ? w[k] : null])));

  useEffect(() => {
    const n = ++seq.current;
    const timer = setTimeout(() => {
      api<{ subject: string; html: string }>("/admissions/waitlist/preview", { method: "POST", body: JSON.stringify({ ...JSON.parse(body), locale: getLocale() }) })
        .then((r) => {
          if (n !== seq.current) return;
          setPreview(r);
          setPreviewFailed(false);
        })
        .catch(() => n === seq.current && setPreviewFailed(true));
    }, 400);
    return () => clearTimeout(timer);
  }, [body, attempt]);

  const save = async () => {
    setSaving(true);
    try {
      const r = await api<{ text: Words }>("/admissions/waitlist/text", { method: "PUT", body });
      // Unless something was typed while it was on its way.
      setW((now) => (now === w ? start(r.text) : now));
      toast.success(t("waitlist.admin.saved"));
      onSaved();
    } catch (err) {
      toast.error((err as Error).message || t("waitlist.admin.saveFailed"));
    } finally {
      setSaving(false);
    }
  };
  const test = async () => {
    setTesting(true);
    try {
      const r = await api<{ to: string }>("/admissions/waitlist/test-email", { method: "POST", body: JSON.stringify({ ...JSON.parse(body), locale: getLocale() }) });
      toast.success(t("admin.admissionSettings.testSent", { to: r.to }));
    } catch (err) {
      toast.error((err as Error).message || t("admin.admissionSettings.testFailed"));
    } finally {
      setTesting(false);
    }
  };
  const field = (k: keyof Words, rows?: number) => (
    <div className="space-y-1.5">
      <Label htmlFor={`waitlist-${k}`}>{t(`waitlist.admin.text.${k}`)}</Label>
      {rows ? <Textarea id={`waitlist-${k}`} rows={rows} maxLength={data.limits[k]} value={w[k]} onChange={(e) => setW((x) => ({ ...x, [k]: e.target.value }))} />
        : <Input id={`waitlist-${k}`} maxLength={data.limits[k]} value={w[k]} onChange={(e) => setW((x) => ({ ...x, [k]: e.target.value }))} />}
    </div>
  );

  return (
    <div className="grid grid-cols-1 gap-6 xl:grid-cols-2">
      <div className="min-w-0 space-y-6">
        <Card>
          <CardHeader><CardTitle className="text-base">{t("waitlist.admin.text.page")}</CardTitle><CardDescription>{t("waitlist.admin.text.pageHint")}</CardDescription></CardHeader>
          <CardContent className="space-y-4">{field("title")}{field("message", 5)}</CardContent>
        </Card>
        <Card>
          <CardHeader><CardTitle className="text-base">{t("waitlist.admin.text.mail")}</CardTitle><CardDescription>{t("waitlist.admin.text.mailHint")}</CardDescription></CardHeader>
          <CardContent className="space-y-4">{field("emailSubject")}{field("emailMessage", 8)}</CardContent>
        </Card>
        <div className="space-y-2 rounded-lg bg-muted/40 p-3 text-xs text-muted-foreground">
          <p>{t("waitlist.admin.text.placeholders", { name: "{name}", school: "{schoolName}", program: "{programName}" })}</p>
          <p>{t("waitlist.admin.text.languages")}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button type="button" onClick={() => void save()} disabled={saving}>{saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}{t("waitlist.admin.text.save")}</Button>
          <Button type="button" variant="outline" onClick={() => void test()} disabled={testing}>{testing ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Send className="mr-2 h-4 w-4" />}{t("waitlist.admin.text.test")}</Button>
          {own && <Button type="button" variant="ghost" className="h-auto min-h-10 whitespace-normal" onClick={() => setW(standard)}>{t("waitlist.admin.text.reset")}</Button>}
        </div>
      </div>
      <div className="min-w-0 space-y-2">
        <p className="text-sm font-semibold">{t("waitlist.admin.text.preview")}</p>
        <div className="overflow-hidden rounded-xl border bg-muted/30" data-testid="waitlist-preview">
          <p className="truncate border-b bg-card px-3 py-2 text-xs"><span className="text-muted-foreground">{t("admin.admissionSettings.subject")}</span> {preview?.subject ?? "…"}</p>
          {previewFailed ? <LoadFailed className="m-3" onRetry={() => setAttempt((n) => n + 1)} /> : <iframe title={t("admin.admissionSettings.emailPreview")} sandbox="" srcDoc={preview?.html ?? ""} className="h-[600px] w-full bg-white" />}
        </div>
      </div>
    </div>
  );
}

export default function AdminWaitlist() {
  const first = new URLSearchParams(window.location.search).get("tab") === "messages" ? "messages" : "people";
  // A tab opened once stays in the page: what was typed in it is still there on coming back.
  const [opened, setOpened] = useState(first === "messages");
  return (
    <AdminLayout>
      <BackLink href="/dashboard/admin/admissions" label={t("admin.admissionSettings.backToAdmissions")} />
      <div className="space-y-6">
        <div>
          <h1>{t("waitlist.admin.title")}</h1>
          <p className="mt-0.5 text-muted-foreground">{t("waitlist.admin.subtitle")}</p>
        </div>
        <Tabs defaultValue={first} onValueChange={(v) => v === "messages" && setOpened(true)}>
          <TabsList className="h-auto flex-wrap">
            <TabsTrigger value="people">{t("waitlist.admin.tabPeople")}</TabsTrigger>
            <TabsTrigger value="messages">{t("waitlist.admin.tabMessages")}</TabsTrigger>
          </TabsList>
          <TabsContent value="people" className="mt-4"><PeopleList /></TabsContent>
          <TabsContent value="messages" forceMount={opened || undefined} className="mt-4 data-[state=inactive]:hidden"><Messages /></TabsContent>
        </Tabs>
      </div>
    </AdminLayout>
  );
}
