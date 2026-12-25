import { useEffect, useState } from "react";
import { Link } from "wouter";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Copy, ExternalLink, HandHeart, HeartHandshake, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { AdminLayout } from "@/components/layout/AdminLayout";
import { EmptyState } from "@/components/common/States";
import { HelpLink } from "@/help/components/HelpLink";
import { SponsorContact } from "@/components/giving/SponsorContact";
import { day, toCents } from "@/components/accounting/shared";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { api, ApiError, CURRENCIES } from "@/lib/admissions";
import { givingErrorText, moneyText, percentOptions, type Donation, type GivingSettings, type Sponsor, type Sponsorship } from "@/lib/giving";
import { ConfirmEmailNotice, isEmailUnverified } from "@/components/account/ConfirmEmailNotice";
import { OwnerOnlyNote, useOwnerPowers } from "@/components/ownerPowers/ownerPowers";
import { t } from "@/i18n";

const TABS = ["sponsorships", "donations", "settings"] as const;
type Tab = (typeof TABS)[number];
const errorText = (err: unknown) => (err instanceof ApiError ? givingErrorText(err.body, err.message) : (err as Error).message);

/** Sponsorships and donations: who offered, who has given, and what the school page offers. */
export default function AdminGiving() {
  const [tab, setTab] = useState<Tab>(() => {
    const q = new URLSearchParams(window.location.search).get("tab") as Tab;
    return TABS.includes(q) ? q : "sponsorships";
  });
  const settings = useQuery({ queryKey: ["giving-settings"], queryFn: () => api<GivingSettings>("/giving/settings") });
  const off = settings.data && !settings.data.sponsorshipEnabled && !settings.data.donationsEnabled;
  return (
    <AdminLayout>
      <div className="space-y-6">
        <div>
          <h1 className="flex items-center gap-2"><HandHeart className="h-6 w-6 text-primary" aria-hidden="true" />{t("nav.giving")}<HelpLink slug="admin-giving" /></h1>
          <p className="text-muted-foreground">{t("giving.admin.lead")}</p>
        </div>
        {settings.data && !settings.data.available && <p className="rounded-xl border border-warning/40 bg-warning/10 p-3 text-sm" role="alert">{t("giving.errors.giving_unavailable")}</p>}
        {settings.data?.available && off && tab !== "settings" && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-primary/30 bg-primary/5 p-4" data-testid="giving-off">
            <p className="min-w-0 flex-1 basis-56 text-sm">{t("giving.admin.offNotice")}</p>
            <Button size="sm" onClick={() => setTab("settings")}>{t("giving.admin.turnOn")}</Button>
          </div>
        )}
        <Tabs value={tab} onValueChange={(v) => setTab(v as Tab)}>
          <TabsList className="flex h-auto w-full flex-wrap justify-start sm:w-auto">
            <TabsTrigger value="sponsorships">{t("giving.admin.tabSponsorships")}</TabsTrigger>
            <TabsTrigger value="donations">{t("giving.admin.tabDonations")}</TabsTrigger>
            <TabsTrigger value="settings">{t("giving.admin.tabSettings")}</TabsTrigger>
          </TabsList>
          <TabsContent value="sponsorships" className="mt-5"><SponsorshipsTab /></TabsContent>
          <TabsContent value="donations" className="mt-5"><DonationsTab /></TabsContent>
          <TabsContent value="settings" className="mt-5">
            {settings.data ? <SettingsTab key={JSON.stringify(editable(settings.data))} saved={settings.data} /> : settings.isError ? <Failed onRetry={() => void settings.refetch()} /> : <Skeleton className="h-64 w-full rounded-xl" />}
          </TabsContent>
        </Tabs>
      </div>
    </AdminLayout>
  );
}

function Failed({ onRetry }: { onRetry: () => void }) {
  return (
    <Card><CardContent className="space-y-3 py-10 text-center text-muted-foreground"><p role="alert">{t("giving.admin.loadFailed")}</p><Button variant="outline" onClick={onRetry}>{t("common.retry")}</Button></CardContent></Card>
  );
}

// ─── Sponsorships ───────────────────────────────────────────────────────────

function SponsorshipsTab() {
  const queryClient = useQueryClient();
  const q = useQuery({ queryKey: ["giving-sponsorships"], queryFn: () => api<{ sponsorships: Sponsorship[] }>("/giving/sponsorships") });
  const [busy, setBusy] = useState<string | null>(null);
  const [ending, setEnding] = useState<Sponsorship | null>(null);
  const [linking, setLinking] = useState<Sponsorship | null>(null);
  const [share, setShare] = useState<{ s: Sponsorship; percent: number } | null>(null);
  const merge = (next: Sponsor) =>
    queryClient.setQueryData<{ sponsorships: Sponsorship[] }>(["giving-sponsorships"], (old) => old && { sponsorships: old.sponsorships.map((s) => (s.applicationId === next.applicationId ? { ...s, ...next } : s)) });
  const run = async (s: Sponsorship, what: "access" | "email" | "end" | "share", percent?: number) => {
    setBusy(`${s.applicationId}:${what}`);
    try {
      if (what === "email") {
        await api(`/giving/sponsorships/${s.applicationId}/email`, { method: "POST" });
        void q.refetch();
      } else if (what === "share") {
        merge(await api<Sponsor>(`/giving/sponsorships/${s.applicationId}`, { method: "PATCH", body: JSON.stringify({ percent }) }));
      } else if (what === "end") {
        merge(await api<Sponsor>(`/giving/sponsorships/${s.applicationId}/end`, { method: "POST" }));
      } else {
        merge(await api<Sponsor>(`/giving/sponsorships/${s.applicationId}/access`, { method: "POST" }));
      }
      toast.success(t(`giving.admin.done.${what}`, { name: `${s.firstName} ${s.lastName}` }));
    } catch (err) {
      toast.error(errorText(err));
    } finally {
      setBusy(null);
    }
  };

  if (q.isError && !q.data) return <Failed onRetry={() => void q.refetch()} />;
  if (!q.data) return <Skeleton className="h-64 w-full rounded-xl" />;
  if (!q.data.sponsorships.length) return <Card><CardContent><EmptyState icon={HeartHandshake} title={t("giving.admin.noSponsorships")} description={t("giving.admin.noSponsorshipsHint")} /></CardContent></Card>;
  return (
    <>
      <ul className="grid grid-cols-1 gap-4 lg:grid-cols-2" data-testid="sponsorship-list">
        {q.data.sponsorships.map((s) => {
          const approved = s.status === "approved";
          const live = approved && !s.endedAt;
          const canLink = live && !s.linked && s.accessNote !== "platform_account" && s.accessNote !== "other_role" && s.accessNote !== "same_person";
          return (
            <li key={s.applicationId} className="min-w-0">
              <Card className="h-full">
                <CardContent className="space-y-3 p-4">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="font-semibold break-words">{s.studentName}</p>
                      <p className="text-sm text-muted-foreground break-words">{s.programName ?? t("admin.admissions.generalAdmission")}</p>
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      <Badge variant="outline">{s.percent}%</Badge>
                      <Badge variant="outline" className={live ? "border-success/30 bg-success/10 text-success" : ""}>{s.endedAt ? t("giving.admin.ended") : approved ? t("giving.admin.active") : s.status === "rejected" ? t("giving.admin.declined") : t("giving.admin.inReview")}</Badge>
                    </div>
                  </div>
                  <SponsorContact sponsor={s} onChanged={merge} showTitle={false} />
                  {live && <p className="text-xs text-muted-foreground">{t(`giving.admin.access.${s.linked ? "linked" : s.accessNote ?? "none"}`, { student: s.studentName })}</p>}
                  <div className="flex flex-wrap gap-2">
                    {!s.endedAt && s.status !== "rejected" && <Button size="sm" variant="outline" onClick={() => setShare({ s, percent: s.percent })}>{t("giving.admin.changeShare")}</Button>}
                    {!approved && <Button size="sm" variant="outline" asChild><Link href={`/dashboard/admin/admissions?review=${s.applicationId}`}>{t("giving.admin.openApplication")}</Link></Button>}
                    {canLink && <Button size="sm" variant="outline" disabled={!!busy} onClick={() => setLinking(s)}>{t("giving.admin.giveAccess")}</Button>}
                    {live && (
                      <Button size="sm" variant="outline" disabled={!!busy} onClick={() => run(s, "email")}>
                        {busy === `${s.applicationId}:email` && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}{t(s.approvedEmailAt ? "giving.admin.emailAgain" : "giving.admin.emailNow")}
                      </Button>
                    )}
                    {live && <Button size="sm" variant="ghost" className="text-destructive" disabled={!!busy} onClick={() => setEnding(s)}>{t("giving.admin.end")}</Button>}
                  </div>
                </CardContent>
              </Card>
            </li>
          );
        })}
      </ul>

      <AlertDialog open={!!share} onOpenChange={(v) => !v && setShare(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("giving.admin.changeShare")}</AlertDialogTitle>
            <AlertDialogDescription>{t("giving.admin.changeShareBody", { name: share ? `${share.s.firstName} ${share.s.lastName}` : "" })}</AlertDialogDescription>
          </AlertDialogHeader>
          {share && <PercentSelect id="share-percent" label={t("giving.sponsor.percent")} value={String(share.percent)} onChange={(v) => setShare({ ...share, percent: Number(v) })} />}
          <AlertDialogFooter>
            <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction onClick={() => share && run(share.s, "share", share.percent)}>{t("common.save")}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <Confirm open={!!linking} onClose={() => setLinking(null)} title={t("giving.admin.giveAccess")} body={t("giving.admin.giveAccessBody", { sponsor: linking ? `${linking.firstName} ${linking.lastName}` : "", student: linking?.studentName ?? "" })} action={t("giving.admin.giveAccess")} onConfirm={() => linking && run(linking, "access")} />
      <Confirm open={!!ending} onClose={() => setEnding(null)} title={t("giving.admin.endTitle")} body={t("giving.admin.endBody", { sponsor: ending ? `${ending.firstName} ${ending.lastName}` : "", student: ending?.studentName ?? "" })} action={t("giving.admin.end")} onConfirm={() => ending && run(ending, "end")} />
    </>
  );
}

function Confirm({ open, onClose, title, body, action, onConfirm }: { open: boolean; onClose: () => void; title: string; body: string; action: string; onConfirm: () => void }) {
  return (
    <AlertDialog open={open} onOpenChange={(v) => !v && onClose()}>
      <AlertDialogContent>
        <AlertDialogHeader><AlertDialogTitle>{title}</AlertDialogTitle><AlertDialogDescription>{body}</AlertDialogDescription></AlertDialogHeader>
        <AlertDialogFooter><AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel><AlertDialogAction onClick={onConfirm}>{action}</AlertDialogAction></AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

// ─── Donations ──────────────────────────────────────────────────────────────

function DonationsTab() {
  const queryClient = useQueryClient();
  const q = useQuery({ queryKey: ["giving-donations"], queryFn: () => api<{ donations: Donation[] }>("/giving/donations") });
  const [busy, setBusy] = useState<string | null>(null);
  const [receiving, setReceiving] = useState<{ d: Donation; amount: string } | null>(null);
  const update = async (d: Donation, status: "received" | "cancelled" | "pending", amountCents?: number) => {
    setBusy(d.id);
    try {
      const next = await api<Donation>(`/giving/donations/${d.id}`, { method: "PATCH", body: JSON.stringify({ status, ...(amountCents !== undefined ? { amountCents } : {}) }) });
      queryClient.setQueryData<{ donations: Donation[] }>(["giving-donations"], (old) => old && { donations: old.donations.map((x) => (x.id === d.id ? next : x)) });
      if (status === "received" && !next.thankedAt) toast.warning(t("giving.admin.receivedNoEmail"));
      else toast.success(t(status === "received" ? (next.thanked ? "giving.admin.receivedThanked" : "giving.admin.receivedAgain") : status === "cancelled" ? "giving.admin.cancelledToast" : "giving.admin.undone", { name: d.donorName }));
    } catch (err) {
      toast.error(errorText(err));
      void q.refetch();
    } finally {
      setBusy(null);
    }
  };
  if (q.isError && !q.data) return <Failed onRetry={() => void q.refetch()} />;
  if (!q.data) return <Skeleton className="h-64 w-full rounded-xl" />;
  const { donations } = q.data;
  if (!donations.length) return <Card><CardContent><EmptyState icon={HandHeart} title={t("giving.admin.noDonations")} description={t("giving.admin.noDonationsHint")} /></CardContent></Card>;
  const totals = new Map<string, number>();
  for (const d of donations) if (d.status === "received") totals.set(d.currency, (totals.get(d.currency) ?? 0) + d.amountCents - d.refundedCents);
  const cents = receiving ? toCents(receiving.amount) : null;
  return (
    <div className="space-y-4">
      {totals.size > 0 && <p className="text-sm text-muted-foreground" data-testid="donation-total">{t("giving.admin.receivedTotal")} <span className="font-semibold text-foreground tabular-nums">{[...totals].map(([c, v]) => moneyText(v, c)).join(" · ")}</span></p>}
      <ul className="space-y-3" data-testid="donation-list">
        {donations.map((d) => (
          <li key={d.id}>
            <Card>
              <CardContent className="flex flex-wrap items-start justify-between gap-3 p-4">
                <div className="min-w-0 flex-1 basis-56 space-y-1 text-sm">
                  <p className="font-semibold break-words">{d.donorName}</p>
                  <p className="text-muted-foreground break-all"><a className="text-primary hover:underline" href={`mailto:${d.donorEmail}`}>{d.donorEmail}</a>{d.donorPhone ? ` · ${d.donorPhone}` : ""}</p>
                  <p className="text-xs text-muted-foreground">{day(d.createdAt)} · {t(`giving.method.${d.method}`)} · <span className="font-mono">{d.reference}</span></p>
                  {d.message && <p className="whitespace-pre-wrap border-l-2 border-border pl-3 [overflow-wrap:anywhere]">{d.message}</p>}
                </div>
                <div className="flex flex-col items-start gap-2 sm:items-end">
                  <p className="text-lg font-semibold tabular-nums">{moneyText(d.amountCents, d.currency)}</p>
                  <Badge variant="outline" className={d.status === "received" ? "border-success/30 bg-success/10 text-success" : d.status === "pending" ? "border-warning/30 bg-warning/10 text-warning" : ""}>{t(`giving.donationStatus.${d.status}`)}</Badge>
                  {d.refundedCents > 0 && d.status === "received" && <p className="text-xs text-muted-foreground">{t("giving.admin.refunded", { amount: moneyText(d.refundedCents, d.currency) })}</p>}
                  {d.method !== "card" && (
                    <div className="flex flex-wrap gap-2">
                      {d.status === "pending" ? (
                        <>
                          <Button size="sm" disabled={busy === d.id} onClick={() => setReceiving({ d, amount: (d.amountCents / 100).toFixed(2) })} data-testid="donation-received">{t("giving.admin.markReceived")}</Button>
                          <Button size="sm" variant="ghost" disabled={busy === d.id} onClick={() => update(d, "cancelled")}>{t("giving.admin.notReceived")}</Button>
                        </>
                      ) : (
                        <Button size="sm" variant="ghost" disabled={busy === d.id} onClick={() => update(d, "pending")} data-testid="donation-undo">{t("giving.admin.undo")}</Button>
                      )}
                    </div>
                  )}
                </div>
              </CardContent>
            </Card>
          </li>
        ))}
      </ul>
      <AlertDialog open={!!receiving} onOpenChange={(v) => !v && setReceiving(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("giving.admin.receiveTitle", { name: receiving?.d.donorName ?? "" })}</AlertDialogTitle>
            <AlertDialogDescription>{t(receiving?.d.thankedAt ? "giving.admin.receiveBodyThanked" : "giving.admin.receiveBody")}</AlertDialogDescription>
          </AlertDialogHeader>
          <div className="space-y-1.5">
            <Label htmlFor="received-amount">{t("giving.admin.amountReceived", { currency: receiving?.d.currency.toUpperCase() ?? "" })}</Label>
            <Input id="received-amount" inputMode="decimal" value={receiving?.amount ?? ""} onChange={(e) => receiving && setReceiving({ ...receiving, amount: e.target.value })} />
          </div>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction disabled={cents == null || cents < 100} onClick={() => receiving && cents != null && update(receiving.d, "received", cents)}>{t("giving.admin.markReceived")}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

// ─── Settings ───────────────────────────────────────────────────────────────

const SCHOOL_DEFAULT = "school";

function PercentSelect({ id, label, value, onChange, schoolDefault }: { id: string; label: string; value: string; onChange: (v: string) => void; schoolDefault?: number }) {
  return (
    <div className="min-w-0 space-y-1.5">
      <Label htmlFor={id} className="break-words">{label}</Label>
      <Select value={value} onValueChange={onChange}>
        <SelectTrigger id={id}><SelectValue /></SelectTrigger>
        <SelectContent>
          {schoolDefault !== undefined && <SelectItem value={SCHOOL_DEFAULT}>{t("giving.admin.sameAsSchool", { percent: schoolDefault })}</SelectItem>}
          {percentOptions().map((p) => <SelectItem key={p} value={String(p)}>{p}%</SelectItem>)}
        </SelectContent>
      </Select>
    </div>
  );
}

function ShareLink({ path }: { path: string }) {
  const url = `${window.location.origin}${path}`;
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      <span className="min-w-0 flex-1 basis-48 break-all font-mono text-xs text-muted-foreground">{url}</span>
      <Button type="button" size="sm" variant="outline" onClick={() => navigator.clipboard.writeText(url).then(() => toast.success(t("common.copied")), () => toast.error(t("giving.errors.generic")))}><Copy className="mr-1.5 h-3.5 w-3.5" />{t("giving.admin.copyLink")}</Button>
      <Button type="button" size="sm" variant="ghost" asChild><a href={path} target="_blank" rel="noreferrer"><ExternalLink className="mr-1.5 h-3.5 w-3.5" />{t("giving.admin.view")}</a></Button>
    </div>
  );
}

/** What the form holds. The rest of the answer (how the school takes money, whether applications are open) may change meanwhile without starting the form over. */
const editable = (s: GivingSettings) => [s.sponsorshipEnabled, s.minPercent, s.sponsorshipMessage, s.donationsEnabled, s.donationMessage, s.donationInstructions, s.amounts, s.currency, s.programs.map((p) => [p.id, p.minPercent])];

function SettingsTab({ saved }: { saved: GivingSettings }) {
  // The sponsorship part belongs to the owner (or an admin they allow); donations to any admin.
  // How donors are told to give is where the money goes: the owner's too, like the payment instructions in Accounting.
  const powers = useOwnerPowers();
  const locked = powers.locked("admission_payments");
  const payoutsLocked = powers.locked("payouts");
  const queryClient = useQueryClient();
  const [d, setD] = useState(saved);
  const [amounts, setAmounts] = useState(() => saved.amounts.map((a) => String(a / 100)).join(", "));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [needsEmail, setNeedsEmail] = useState(false);
  const set = (patch: Partial<GivingSettings>) => setD((v) => ({ ...v, ...patch }));
  const amountsOf = (text: string) => text.split(/[;,\s]+/).filter(Boolean).map(toCents);
  const dirty = JSON.stringify(editable(d)) !== JSON.stringify(editable(saved)) || amounts !== saved.amounts.map((a) => String(a / 100)).join(", ");
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  const save = async () => {
    setError(null);
    setNeedsEmail(false);
    const list = amountsOf(amounts);
    if (list.length > 6 || list.some((a) => a == null || a < 100)) return setError(t("giving.admin.amountsInvalid"));
    setBusy(true);
    try {
      const next = await api<GivingSettings>("/giving/settings", {
        method: "PUT",
        body: JSON.stringify({
          sponsorshipEnabled: d.sponsorshipEnabled, minPercent: d.minPercent, sponsorshipMessage: d.sponsorshipMessage?.trim() || null,
          donationsEnabled: d.donationsEnabled, donationMessage: d.donationMessage?.trim() || null, donationInstructions: d.donationInstructions?.trim() || null,
          amounts: list, currency: d.currency,
          programMinimums: d.programs.filter((p) => p.minPercent !== null).map((p) => ({ programId: p.id, minPercent: p.minPercent })),
        }),
      });
      queryClient.setQueryData(["giving-settings"], next);
      // Tuition's "Payments to complete an admission" shows whether sponsoring is on and the smallest share.
      void queryClient.invalidateQueries({ queryKey: ["admission-payment-settings"] });
      toast.success(t("giving.admin.saved"));
    } catch (err) {
      if (isEmailUnverified(err)) setNeedsEmail(true);
      else setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  const programs = d.programs.filter((p) => p.isActive || p.minPercent !== null);
  return (
    <div className="space-y-5" data-testid="giving-settings">
      <Card>
        <CardHeader>
          <div className="flex items-start justify-between gap-4">
            <div className="min-w-0"><CardTitle className="flex items-center gap-2 text-lg"><HeartHandshake className="h-5 w-5 text-primary" aria-hidden="true" />{t("giving.admin.tabSponsorships")}</CardTitle><CardDescription className="mt-1">{t("giving.admin.sponsorshipExplain")}</CardDescription></div>
            <Switch aria-label={t("giving.admin.sponsorshipSwitch")} checked={d.sponsorshipEnabled} disabled={locked} onCheckedChange={(v) => set({ sponsorshipEnabled: v })} />
          </div>
        </CardHeader>
        {locked && <CardContent className={d.sponsorshipEnabled ? "pb-4" : ""}><OwnerOnlyNote /></CardContent>}
        {d.sponsorshipEnabled && (
          <CardContent>
          <fieldset disabled={locked} className="m-0 min-w-0 space-y-5 border-0 p-0">
            {!saved.applicationsOpen && <p className="rounded-lg border border-warning/30 bg-warning/10 p-3 text-sm">{t("giving.admin.applicationsClosed")}</p>}
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <PercentSelect id="min-school" label={t("giving.admin.minSchool")} value={String(d.minPercent)} onChange={(v) => set({ minPercent: Number(v) })} />
            </div>
            <p className="text-xs text-muted-foreground">{t("giving.admin.minHint")}</p>
            {programs.length > 0 && (
              <fieldset className="min-w-0">
                <legend className="mb-3 text-sm font-semibold">{t("giving.admin.minPrograms")}</legend>
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
                  {programs.map((p) => (
                    <PercentSelect key={p.id} id={`min-${p.id}`} label={p.name} schoolDefault={d.minPercent} value={p.minPercent === null ? SCHOOL_DEFAULT : String(p.minPercent)} onChange={(v) => set({ programs: d.programs.map((x) => (x.id === p.id ? { ...x, minPercent: v === SCHOOL_DEFAULT ? null : Number(v) } : x)) })} />
                  ))}
                </div>
              </fieldset>
            )}
            <div className="space-y-1.5">
              <Label htmlFor="sponsor-message">{t("giving.admin.sponsorMessage")}</Label>
              <Textarea id="sponsor-message" rows={3} maxLength={1000} placeholder={t("giving.public.sponsorBody", { school: "…" })} value={d.sponsorshipMessage ?? ""} onChange={(e) => set({ sponsorshipMessage: e.target.value || null })} />
            </div>
            <p className="text-sm text-muted-foreground">{t("giving.admin.whenPaid")} <Link href="/dashboard/admin/tuition#admission-payments" className="font-medium text-foreground underline underline-offset-4">{t("admissionPayments.settings.title")}</Link></p>
          </fieldset>
          {saved.sponsorshipEnabled && saved.slug && <div className="mt-5"><ShareLink path={`/${saved.slug}/apply?sponsor=1`} /></div>}
          </CardContent>
        )}
      </Card>
      <Card>
        <CardHeader>
          <div className="flex items-start justify-between gap-4">
            <div className="min-w-0"><CardTitle className="flex items-center gap-2 text-lg"><HandHeart className="h-5 w-5 text-primary" aria-hidden="true" />{t("giving.admin.tabDonations")}</CardTitle><CardDescription className="mt-1">{t("giving.admin.donationExplain")}</CardDescription></div>
            <Switch aria-label={t("giving.admin.donationSwitch")} checked={d.donationsEnabled} onCheckedChange={(v) => set({ donationsEnabled: v })} />
          </div>
        </CardHeader>
        {d.donationsEnabled && (
          <CardContent className="space-y-5">
            <p className="text-sm text-muted-foreground">{saved.methods.some((m) => m !== "other") ? t("giving.admin.methodsNow", { methods: saved.methods.filter((m) => m !== "other").map((m) => t(`giving.method.${m}`)).join(", ") }) : t("giving.admin.methodsNone")}</p>
            <div className="space-y-1.5">
              <Label htmlFor="donation-instructions">{t("giving.admin.instructions")}</Label>
              <Textarea id="donation-instructions" rows={3} maxLength={1000} placeholder={t("giving.admin.instructionsPlaceholder")} value={d.donationInstructions ?? ""} disabled={payoutsLocked} onChange={(e) => set({ donationInstructions: e.target.value || null })} />
              <p className="text-xs text-muted-foreground">{t("giving.admin.instructionsHint")}</p>
              {payoutsLocked && <OwnerOnlyNote />}
            </div>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="donation-currency">{t("giving.admin.currency")}</Label>
                <Select value={d.currency} onValueChange={(currency) => set({ currency })}>
                  <SelectTrigger id="donation-currency"><SelectValue /></SelectTrigger>
                  <SelectContent>{CURRENCIES.map((c) => <SelectItem key={c} value={c}>{c.toUpperCase()}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="donation-amounts">{t("giving.admin.amounts")}</Label>
                <Input id="donation-amounts" value={amounts} onChange={(e) => setAmounts(e.target.value)} placeholder="25, 50, 100, 250" />
                <p className="text-xs text-muted-foreground">{t("giving.admin.amountsHint")}</p>
              </div>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="donation-message">{t("giving.admin.donationMessage")}</Label>
              <Textarea id="donation-message" rows={3} maxLength={1000} placeholder={t("giving.public.donateBody", { school: "…" })} value={d.donationMessage ?? ""} onChange={(e) => set({ donationMessage: e.target.value || null })} />
            </div>
            {saved.donationsEnabled && saved.slug && <ShareLink path={`/${saved.slug}/donate`} />}
          </CardContent>
        )}
      </Card>
      {needsEmail && <ConfirmEmailNotice />}
      {error && <p className="text-sm text-destructive" role="alert" data-testid="giving-error">{error}</p>}
      <div className="flex justify-end">
        <Button onClick={save} disabled={busy || !dirty} data-testid="giving-save">{busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}{t("common.save")}</Button>
      </div>
    </div>
  );
}
