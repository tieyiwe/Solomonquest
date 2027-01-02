import { useEffect, useState } from "react";
import { useLocation, useParams } from "wouter";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Crown, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { t } from "@/i18n";
import { formatDateTime } from "@/i18n/format";
import { api, ApiError } from "@/lib/admissions";
import { switchActiveSchool } from "@/lib/memberships";
import { setPageMeta } from "@/lib/seo";
import { PublicLayout } from "@/components/layout/PublicLayout";
import { LoadFailed } from "@/components/common/States";
import { Container, PaperBackdrop, PaperCard } from "@/components/public/Primitives";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { EmailCodeBox, useEmailVerification } from "@/components/account/EmailVerification";
import { ConfirmEmailNotice, isEmailUnverified } from "@/components/account/ConfirmEmailNotice";
import { answerLost, ownershipError } from "@/components/ownership/shared";

interface TransferView {
  id: string;
  schoolId: string;
  schoolName: string;
  status: "pending" | "accepted" | "cancelled" | "expired";
  fromName: string;
  expiresAt: string;
  attemptsLeft: number;
  emailVerified: boolean;
  inThisSchool: boolean;
}

/**
 * /ownership-transfer/:id: the person a school's owner wants to hand the
 * school to accepts it with their own password and the transfer code the
 * owner gave them (api-server routes/ownership-transfer.ts). Their email
 * must be confirmed first (the code box is right here). Only that person can
 * open it; everyone else is told it isn't for them.
 */
export default function AcceptTransfer() {
  const { id = "" } = useParams<{ id: string }>();
  const [, setLocation] = useLocation();
  const queryClient = useQueryClient();
  const email = useEmailVerification();
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [switching, setSwitching] = useState(false);
  const [needsEmail, setNeedsEmail] = useState(false);

  useEffect(() => setPageMeta({ title: t("ownership.accept.docTitle") }), []);

  const { data, error: loadError, isLoading, refetch } = useQuery({
    queryKey: ["ownership-transfer-view", id],
    queryFn: () => api<TransferView>(`/ownership-transfers/${encodeURIComponent(id)}`),
    retry: false,
  });

  const accept = async () => {
    if (!data) return;
    setBusy(true);
    setError("");
    const theirs = () => {
      toast.success(t("ownership.accept.done", { school: data.schoolName }));
      // A new role in this school (admin, owner): start the app over there.
      window.location.assign("/dashboard/admin");
    };
    try {
      await api(`/ownership-transfers/${encodeURIComponent(id)}/accept`, { method: "POST", body: JSON.stringify({ password, code }) });
      theirs();
    } catch (err) {
      // Accepted already, and only the answer got lost (or in another tab): the school is theirs.
      if ((answerLost(err) || (err instanceof ApiError && err.status === 410)) && (await refetch()).data?.status === "accepted") return theirs();
      if (isEmailUnverified(err)) setNeedsEmail(true);
      else setError(ownershipError(err));
      if (err instanceof ApiError && err.code === "too_many_wrong_codes") void refetch();
      if (err instanceof ApiError && err.code === "wrong_transfer_code") setCode("");
    } finally {
      setBusy(false);
      setPassword("");
    }
  };

  const goToSchool = async () => {
    if (!data) return;
    setSwitching(true);
    try {
      await switchActiveSchool(data.schoolId, queryClient, setLocation, `/ownership-transfer/${data.id}`, data.schoolName);
      await refetch();
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setSwitching(false);
    }
  };

  const unverified = needsEmail || (data ? !data.emailVerified && !email.status?.verified : false);

  return (
    <PublicLayout>
      <PaperBackdrop>
        <Container className="py-12 sm:py-20">
          <PaperCard className="mx-auto max-w-lg p-6 sm:p-10">
            <div data-testid="accept-transfer-page">
              {isLoading ? (
                <div className="flex justify-center py-6" role="status">
                  <Loader2 className="h-5 w-5 animate-spin text-ink-soft" aria-hidden="true" />
                </div>
              ) : loadError || !data ? (
                <div className="space-y-4">
                  <h1 className="font-serif text-[1.75rem] leading-tight text-ink">{t("ownership.accept.docTitle")}</h1>
                  {loadError instanceof ApiError && loadError.status < 500 && loadError.status !== 429
                    ? <p role="alert" className="text-sm text-destructive" data-testid="accept-transfer-missing">{ownershipError(loadError)}</p>
                    : <LoadFailed onRetry={() => void refetch()} />}
                </div>
              ) : (
                <div className="space-y-5">
                  <div className="flex items-start gap-3">
                    <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-gold/15">
                      <Crown className="h-5 w-5 text-gold-ink" aria-hidden="true" />
                    </div>
                    <div className="min-w-0">
                      <h1 className="font-serif text-[1.75rem] leading-tight text-ink break-words">{t("ownership.accept.title", { school: data.schoolName })}</h1>
                      <p className="mt-1 text-ink-soft">{t("ownership.accept.from", { name: data.fromName, school: data.schoolName })}</p>
                    </div>
                  </div>
                  {data.status !== "pending" ? (
                    <p className="rounded-lg border bg-muted/40 p-3 text-sm" data-testid="accept-transfer-status">{t(`ownership.accept.${data.status}`)}</p>
                  ) : !data.inThisSchool ? (
                    <div className="space-y-3">
                      <p className="text-sm text-ink-soft">{t("ownership.accept.switchBody", { school: data.schoolName })}</p>
                      <Button onClick={() => void goToSchool()} disabled={switching} data-testid="accept-transfer-switch">
                        {switching && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
                        {t("ownership.accept.switch", { school: data.schoolName })}
                      </Button>
                    </div>
                  ) : unverified ? (
                    <div className="space-y-4">
                      <ConfirmEmailNotice />
                      {email.status?.email && (
                        <EmailCodeBox
                          email={email.status.email}
                          sent={false}
                          onVerified={() => {
                            email.setVerified();
                            setNeedsEmail(false);
                            void refetch();
                          }}
                          testId="accept-transfer-email"
                        />
                      )}
                    </div>
                  ) : (
                    <form
                      className="space-y-4"
                      onSubmit={(e) => {
                        e.preventDefault();
                        void accept();
                      }}
                    >
                      <p className="text-sm text-ink-soft">{t("ownership.accept.how", { name: data.fromName, count: 5 })}</p>
                      <div className="space-y-1.5">
                        <Label htmlFor="accept-password">{t("ownership.password")}</Label>
                        <Input id="accept-password" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} data-testid="accept-transfer-password" />
                      </div>
                      <div className="space-y-1.5">
                        <Label htmlFor="accept-code">{t("ownership.accept.code")}</Label>
                        <Input
                          id="accept-code"
                          autoComplete="off"
                          autoCapitalize="characters"
                          spellCheck={false}
                          maxLength={14}
                          placeholder="XXXX-XXXX-XX"
                          className="font-mono tracking-[0.2em]"
                          value={code}
                          onChange={(e) => setCode(e.target.value.toUpperCase())}
                          data-testid="accept-transfer-code"
                        />
                      </div>
                      <p className="text-xs text-muted-foreground">{t("ownership.accept.expires", { date: formatDateTime(data.expiresAt) })}</p>
                      {error && <p role="alert" className="text-sm text-destructive" data-testid="accept-transfer-error">{error}</p>}
                      <Button type="submit" className="w-full" disabled={busy || !password || code.replace(/[\s-]/g, "").length !== 10} data-testid="accept-transfer-submit">
                        {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
                        {t("ownership.accept.submit")}
                      </Button>
                    </form>
                  )}
                </div>
              )}
            </div>
          </PaperCard>
        </Container>
      </PaperBackdrop>
    </PublicLayout>
  );
}
