import { useEffect, useRef, useState } from "react";
import { useSubmissionId } from "@/lib/submissionId";
import { Link, useParams, useSearch } from "wouter";
import { useQuery } from "@tanstack/react-query";
import { getGetSchoolBySlugQueryKey, useGetSchoolBySlug } from "@workspace/api-client-react";
import { ArrowLeft, CreditCard, HandHeart, HeartHandshake, Landmark, Loader2 } from "lucide-react";
import { PublicLayout } from "@/components/layout/PublicLayout";
import { SchoolUnavailable } from "@/components/public/SchoolUnavailable";
import { SchoolShell } from "@/components/public/SchoolTheme";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { PhoneInput } from "@/components/forms/PhoneInput";
import { RecipientBlock } from "@/components/payments/zelle/ZellePayPanel";
import { toCents } from "@/components/accounting/shared";
import { useAuth } from "@/contexts/AuthContext";
import { isSchoolUnavailable } from "@/lib/publicFetch";
import { EMAIL_RE, fetchPublicGiving, givingErrorText, moneyText, type DonationMethod, type DonationStarted } from "@/lib/giving";
import { cn } from "@/lib/utils";
import { getLocale, t } from "@/i18n";
import { useKeptState } from "@/lib/keptState";

const METHOD_ICON: Record<DonationMethod, React.ElementType> = { card: CreditCard, zelle: Landmark, other: HeartHandshake };
const MIN_CENTS = 100;
const MAX_CENTS = 100_000_00;

/** Give money to a school (/:slug/donate): by card, Zelle or the school's own way. Stripe returns here. */
export default function SchoolDonate() {
  const slug = useParams().slug ?? "";
  const { user } = useAuth();
  const query = new URLSearchParams(useSearch());
  const [checkout] = useState(() => ({ result: query.get("checkout"), session: query.get("session") }));

  const { data: school, isLoading, error: schoolError } = useGetSchoolBySlug(slug, { query: { queryKey: getGetSchoolBySlugQueryKey(slug), enabled: !!slug } });
  const schoolErr = schoolError as { status?: number; data?: unknown } | null;
  const { data: giving, isError, refetch } = useQuery({
    queryKey: ["public-giving", school?.id],
    queryFn: () => fetchPublicGiving(school!.id),
    enabled: !!school?.id,
    retry: 1,
  });

  // Kept through a change of language (lib/keptState.ts): the form, and the instructions after a promise.
  const keep = `donate:${slug}:${user?.id ?? "guest"}:`;
  const [amount, setAmount] = useKeptState(keep + "amount", "");
  const [method, setMethod] = useKeptState<DonationMethod | null>(keep + "method", null);
  const [name, setName] = useKeptState(keep + "name", "");
  const [email, setEmail] = useKeptState(keep + "email", "");
  const [phone, setPhone] = useKeptState(keep + "phone", "");
  const [message, setMessage] = useKeptState(keep + "message", "");
  const [busy, setBusy] = useState(false);
  const submission = useSubmissionId();
  const [error, setError] = useState<string | null>(null);
  // Which box the message is about: it is marked, and the keyboard goes there.
  const [wrong, setWrong] = useState<"amount" | "name" | "email" | null>(null);
  const [done, setDone] = useKeptState<(DonationStarted & { amountCents: number; currency: string }) | null>(keep + "done", null);
  const [paid, setPaid] = useState<null | "checking" | "received" | "processing">(checkout.result === "success" && checkout.session ? "checking" : null);

  // Signed in: their own name and email, still editable.
  const prefilled = useRef(false);
  useEffect(() => {
    if (!user || prefilled.current) return;
    prefilled.current = true;
    setName((v) => v || [user.firstName, user.lastName].filter(Boolean).join(" "));
    setEmail((v) => v || user.email || "");
  }, [user]);

  // Back from Stripe: ask the server whether the payment arrived.
  useEffect(() => {
    if (paid !== "checking" || !school?.id) return;
    let tries = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let gone = false;
    const ask = async () => {
      tries++;
      try {
        const res = await fetch(`/api/schools/${school.id}/donations/confirm`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ sessionId: checkout.session }) });
        const body = (await res.json().catch(() => ({}))) as { received?: boolean };
        if (gone) return;
        if (body.received) return setPaid("received");
      } catch {
        /* asked again below */
      }
      if (gone) return;
      if (tries >= 5) setPaid("processing");
      else timer = setTimeout(ask, 2000);
    };
    void ask();
    return () => {
      gone = true;
      clearTimeout(timer);
    };
  }, [paid, school?.id, checkout.session]);

  if (isLoading || (school && !giving && !isError)) {
    return (
      <PublicLayout>
        <div className="container mx-auto max-w-2xl px-4 py-16" role="status" aria-label={t("schoolSite.loading")}>
          <Skeleton className="mb-4 h-12 w-3/4" />
          <Skeleton className="h-72 w-full rounded-xl" />
        </div>
      </PublicLayout>
    );
  }
  if (!school) {
    if (isSchoolUnavailable(schoolErr?.status, schoolErr?.data)) return <SchoolUnavailable />;
    return (
      <PublicLayout>
        <div className="container mx-auto max-w-lg px-4 py-28 text-center">
          <h1 className="sq-h2 text-ink">{t("schoolSite.notFound.eyebrow")}</h1>
        </div>
      </PublicLayout>
    );
  }

  const record = school as unknown as Record<string, unknown> & { name: string; slug: string };
  const backLink = (
    <Button variant="ghost" size="sm" asChild className="-ml-2 mb-6 min-h-11 text-ink-soft hover:text-ink">
      <Link href={`/${school.slug}`}><ArrowLeft className="mr-2 h-4 w-4" />{t("schoolSite.apply.backTo", { school: school.name })}</Link>
    </Button>
  );
  const thanks = (title: string, body: string, testId: string, children?: React.ReactNode) => (
    <SchoolShell school={record}>
      <div className="container mx-auto max-w-2xl px-4 py-10 sm:py-14">
        {backLink}
        <div className="mb-8 text-center" data-testid={testId}>
          <HandHeart className="mx-auto h-10 w-10 text-[color:var(--school-heading)]" aria-hidden="true" />
          <h1 className="sq-h2 mt-4 text-[color:var(--school-heading)]">{title}</h1>
          <p className="mt-3 text-ink-soft">{body}</p>
        </div>
        {children}
      </div>
    </SchoolShell>
  );

  if (paid === "checking") return thanks(t("giving.donate.checkingTitle"), t("giving.donate.checkingBody"), "donate-checking", <Loader2 className="mx-auto h-6 w-6 animate-spin" aria-hidden="true" />);
  if (paid === "received") return thanks(t("giving.donate.receivedTitle"), t("giving.donate.receivedBody", { school: school.name }), "donate-received");
  if (paid === "processing") return thanks(t("giving.donate.processingTitle"), t("giving.donate.processingBody", { school: school.name }), "donate-processing");
  if (done) {
    return thanks(
      t("giving.donate.promisedTitle"),
      t("giving.donate.promisedBody", { school: school.name, amount: moneyText(done.amountCents, done.currency) }),
      "donate-promised",
      <Card>
        <CardContent className="space-y-4 p-4 sm:p-6">
          <h2 className="font-semibold">{t("giving.donate.howTo")}</h2>
          {done.zelle ? (
            <RecipientBlock zelle={done.zelle} amountCents={done.amountCents} memoCode={done.reference} />
          ) : (
            <>
              <p className="whitespace-pre-wrap text-sm [overflow-wrap:anywhere]" data-testid="donate-instructions">{done.instructions}</p>
              <p className="text-sm text-muted-foreground">{t("giving.donate.quote")} <span className="font-mono font-semibold text-foreground" data-testid="donate-reference">{done.reference}</span></p>
            </>
          )}
          <p className="text-xs text-muted-foreground">{t("giving.donate.afterwards", { school: school.name })}</p>
        </CardContent>
      </Card>
    );
  }

  const offer = giving?.donations ?? null;
  if (!offer) {
    return thanks(
      t(isError ? "giving.donate.failedTitle" : "giving.donate.offTitle"),
      t(isError ? "giving.donate.failedBody" : "giving.donate.offBody", { school: school.name }),
      "donate-off",
      isError ? <div className="text-center"><Button variant="outline" onClick={() => void refetch()}>{t("common.retry")}</Button></div> : undefined
    );
  }

  const cents = toCents(amount);
  const amountOk = cents != null && cents >= MIN_CENTS && cents <= MAX_CENTS;
  const chosen = method ?? offer.methods[0];
  const marked = (box: typeof wrong) => ({ required: true, "aria-invalid": wrong === box, "aria-describedby": wrong === box ? "donate-error" : undefined });

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setError(null);
    setWrong(null);
    const fix = (box: "amount" | "name" | "email") => {
      setError(t(`giving.errors.invalid_${box}`));
      setWrong(box);
      document.getElementById(`donate-${box}`)?.focus();
    };
    if (!amountOk) return fix("amount");
    if (!name.trim()) return fix("name");
    if (!EMAIL_RE.test(email.trim())) return fix("email");
    setBusy(true);
    const gift = { name: name.trim(), email: email.trim(), phone: phone.trim() || undefined, message: message.trim() || undefined, amountCents: cents, method: chosen, locale: getLocale() };
    try {
      const res = await fetch(`/api/schools/${school.id}/donations`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...gift, requestId: submission.idFor(gift) }),
      });
      const body = (await res.json().catch(() => ({}))) as DonationStarted & { code?: string; error?: string };
      if (!res.ok) return setError(res.status === 429 ? t("giving.errors.rate_limited") : givingErrorText(body));
      if (body.url) {
        window.location.href = body.url;
        return;
      }
      submission.done();
      setDone({ ...body, amountCents: cents!, currency: offer.currency });
      window.scrollTo({ top: 0 });
    } catch {
      setError(t("giving.errors.generic"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <SchoolShell school={record}>
      <div className="container mx-auto max-w-2xl px-4 py-10 sm:py-14">
        {backLink}
        <div className="mb-8 text-center">
          <p className="sq-eyebrow text-ink-soft">{t("giving.public.eyebrow")}</p>
          <h1 className="sq-h2 mt-3 text-[color:var(--school-heading)]">{t("giving.public.donateTitle", { school: school.name })}</h1>
          <p className="mt-3 whitespace-pre-line text-ink-soft [overflow-wrap:anywhere]">{offer.message ?? t("giving.public.donateBody", { school: school.name })}</p>
        </div>
        {checkout.result === "cancelled" && <p className="mb-5 rounded-xl border border-border bg-muted/40 p-3 text-sm" role="status">{t("giving.donate.cancelled")}</p>}
        <Card>
          <CardContent className="p-4 sm:p-6">
            <form onSubmit={submit} className="space-y-6" noValidate data-testid="donate-form">
              <fieldset className="space-y-3">
                <legend className="mb-2 font-semibold">{t("giving.donate.amount")}</legend>
                {offer.amounts.length > 0 && (
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                    {offer.amounts.map((a) => (
                      <button key={a} type="button" aria-pressed={cents === a} onClick={() => setAmount((a / 100).toFixed(a % 100 ? 2 : 0))} className={cn("min-h-11 min-w-0 rounded-xl border-2 px-2 py-2 text-sm font-semibold transition-colors [overflow-wrap:anywhere]", cents === a ? "border-primary bg-primary/5" : "border-border hover:border-primary/50")}>
                        {moneyText(a, offer.currency)}
                      </button>
                    ))}
                  </div>
                )}
                <div className="space-y-1.5">
                  <Label htmlFor="donate-amount">{t("giving.donate.otherAmount", { currency: offer.currency.toUpperCase() })}</Label>
                  <Input id="donate-amount" {...marked("amount")} inputMode="decimal" autoComplete="off" placeholder="50" value={amount} onChange={(e) => setAmount(e.target.value)} />
                </div>
              </fieldset>
              {offer.methods.length > 1 && (
                <fieldset>
                  <legend className="mb-2 font-semibold">{t("giving.donate.method")}</legend>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                    {offer.methods.map((m) => {
                      const Icon = METHOD_ICON[m];
                      return (
                        <label key={m} className={cn("flex min-h-11 cursor-pointer items-center gap-2 rounded-xl border-2 px-3 py-2 text-sm font-medium has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring", chosen === m ? "border-primary bg-primary/5" : "border-border")}>
                          <input type="radio" name="donate-method" className="sr-only" checked={chosen === m} onChange={() => setMethod(m)} />
                          <Icon className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />{t(`giving.method.${m}`)}
                        </label>
                      );
                    })}
                  </div>
                </fieldset>
              )}
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div className="space-y-1.5"><Label htmlFor="donate-name">{t("giving.donate.name")}</Label><Input id="donate-name" {...marked("name")} autoComplete="name" maxLength={100} value={name} onChange={(e) => setName(e.target.value)} /></div>
                <div className="space-y-1.5"><Label htmlFor="donate-email">{t("giving.donate.email")}</Label><Input id="donate-email" {...marked("email")} type="email" inputMode="email" autoComplete="email" maxLength={254} value={email} onChange={(e) => setEmail(e.target.value)} /></div>
              </div>
              <div className="space-y-1.5"><Label htmlFor="donate-phone">{t("giving.donate.phone")}</Label><PhoneInput id="donate-phone" value={phone} onChange={setPhone} /></div>
              <div className="space-y-1.5"><Label htmlFor="donate-message">{t("giving.donate.message")}</Label><Textarea id="donate-message" rows={3} maxLength={1000} value={message} onChange={(e) => setMessage(e.target.value)} /></div>
              {error && <p id="donate-error" className="text-sm text-destructive" role="alert" data-testid="donate-error">{error}</p>}
              <Button type="submit" size="lg" className="w-full" disabled={busy}>
                {busy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" /> : <HandHeart className="mr-2 h-4 w-4" aria-hidden="true" />}
                {amountOk ? t("giving.donate.submitAmount", { amount: moneyText(cents!, offer.currency) }) : t("giving.donate.submit")}
              </Button>
              <p className="text-xs text-muted-foreground">{t("giving.donate.privacy", { school: school.name })}</p>
            </form>
          </CardContent>
        </Card>
      </div>
    </SchoolShell>
  );
}
