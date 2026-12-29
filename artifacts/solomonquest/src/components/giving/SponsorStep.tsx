import { useState } from "react";
import { ArrowLeft, ArrowRight, HeartHandshake } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { PhoneInput } from "@/components/forms/PhoneInput";
import { EMAIL_RE, moneyText, percentOptions, RELATIONSHIPS, shareCents } from "@/lib/giving";
import { t } from "@/i18n";

/**
 * Applying for someone else (?sponsor=1): the student, how to reach the
 * sponsor, how they know each other, the share they will pay and their word
 * that they will. Server: api-server lib/sponsorship.ts checkSponsorship.
 */
export interface SponsorDraft {
  studentFirstName: string;
  studentLastName: string;
  studentEmail: string;
  studentEmailAgain: string;
  phone: string;
  relationship: string;
  relationshipOther: string;
  percent: number | null;
  responsible: boolean;
}

export const EMPTY_SPONSOR: SponsorDraft = {
  studentFirstName: "", studentLastName: "", studentEmail: "", studentEmailAgain: "",
  phone: "", relationship: "", relationshipOther: "", percent: null, responsible: false,
};

const email = (v: string) => v.trim().toLowerCase();

/** The chosen share, never under what this program asks for. */
export const sponsorPercent = (d: SponsorDraft, min: number) => Math.max(d.percent ?? min, min);

/** What still has to be filled in, as a key of giving.sponsor.missing; null when it's complete. */
export function sponsorMissing(d: SponsorDraft, sponsorEmail: string | null | undefined): string | null {
  if (!d.studentFirstName.trim() || !d.studentLastName.trim()) return "studentName";
  if (!EMAIL_RE.test(email(d.studentEmail))) return "studentEmail";
  if (sponsorEmail && email(d.studentEmail) === email(sponsorEmail)) return "sameEmail";
  if (email(d.studentEmail) !== email(d.studentEmailAgain)) return "emailsDiffer";
  if (d.phone.replace(/\D/g, "").length < 7) return "phone";
  if (!d.relationship || (d.relationship === "other" && !d.relationshipOther.trim())) return "relationship";
  if (!d.responsible) return "responsible";
  return null;
}

/** The request body's `sponsorship` (POST /applications and /guest-applications). */
export function sponsorshipPayload(d: SponsorDraft, min: number) {
  return {
    student: { firstName: d.studentFirstName.trim(), lastName: d.studentLastName.trim(), email: email(d.studentEmail) },
    phone: d.phone.trim(),
    relationship: d.relationship,
    ...(d.relationship === "other" ? { relationshipOther: d.relationshipOther.trim() } : {}),
    percent: sponsorPercent(d, min),
    responsible: d.responsible,
  };
}

/** The box a missing answer belongs to. */
const boxOf = (missing: string, d: SponsorDraft) =>
  missing === "studentName" ? (d.studentFirstName.trim() ? "sp-last" : "sp-first")
  : missing === "studentEmail" || missing === "sameEmail" ? "sp-email"
  : missing === "emailsDiffer" ? "sp-email2"
  : missing === "relationship" ? (d.relationship === "other" ? "sp-relationship-other" : "sp-relationship")
  : `sp-${missing}`;

export function SponsorStep({
  schoolName,
  sponsorEmail,
  minPercent,
  tuition,
  value,
  onChange,
  onBack,
  onContinue,
}: {
  schoolName: string;
  sponsorEmail: string | null | undefined;
  minPercent: number;
  tuition: { amountCents: number; currency: string } | null;
  value: SponsorDraft;
  onChange: (v: SponsorDraft) => void;
  onBack: () => void;
  onContinue: () => void;
}) {
  const set = (patch: Partial<SponsorDraft>) => onChange({ ...value, ...patch });
  const [tried, setTried] = useState(false);
  const missing = sponsorMissing(value, sponsorEmail);
  const percent = sponsorPercent(value, minPercent);
  const student = value.studentFirstName.trim() || t("giving.sponsor.theStudent");
  const emailsDiffer = !!value.studentEmailAgain && email(value.studentEmail) !== email(value.studentEmailAgain);

  return (
    <div className="space-y-6" data-testid="sponsor-step">
      <div>
        <h2 className="font-serif text-2xl sm:text-[1.75rem] font-semibold text-foreground mb-1">{t("giving.sponsor.stepTitle")}</h2>
        <p className="text-muted-foreground text-sm">{t("giving.sponsor.stepLead")}</p>
      </div>

      <Card>
        <CardContent className="p-4 sm:p-6 space-y-4">
          <h3 className="font-semibold text-foreground">{t("giving.sponsor.studentTitle")}</h3>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="sp-first">{t("schoolSite.guest.firstName")} *</Label>
              <Input id="sp-first" autoComplete="off" maxLength={100} value={value.studentFirstName} onChange={(e) => set({ studentFirstName: e.target.value })} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="sp-last">{t("schoolSite.guest.lastName")} *</Label>
              <Input id="sp-last" autoComplete="off" maxLength={100} value={value.studentLastName} onChange={(e) => set({ studentLastName: e.target.value })} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="sp-email">{t("giving.sponsor.studentEmail")} *</Label>
              <Input id="sp-email" type="email" inputMode="email" autoComplete="off" maxLength={254} value={value.studentEmail} onChange={(e) => set({ studentEmail: e.target.value })} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="sp-email2">{t("giving.sponsor.studentEmailAgain")} *</Label>
              <Input id="sp-email2" type="email" inputMode="email" autoComplete="off" maxLength={254} aria-invalid={emailsDiffer} aria-describedby={emailsDiffer ? "sp-email2-problem" : undefined} value={value.studentEmailAgain} onChange={(e) => set({ studentEmailAgain: e.target.value })} />
              {emailsDiffer && <p id="sp-email2-problem" className="text-xs text-destructive">{t("giving.sponsor.missing.emailsDiffer")}</p>}
            </div>
          </div>
          <p className="text-xs text-muted-foreground">{t("giving.sponsor.surprise", { school: schoolName })}</p>
        </CardContent>
      </Card>

      <Card>
        <CardContent className="p-4 sm:p-6 space-y-4">
          <h3 className="font-semibold text-foreground">{t("giving.sponsor.youTitle")}</h3>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="sp-phone">{t("giving.sponsor.phone")} *</Label>
              <PhoneInput id="sp-phone" value={value.phone} onChange={(phone) => set({ phone })} />
              <p className="text-xs text-muted-foreground">{t("giving.sponsor.phoneHint", { school: schoolName })}</p>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="sp-relationship">{t("giving.sponsor.relationship", { student })} *</Label>
              <Select value={value.relationship} onValueChange={(relationship) => set({ relationship })}>
                <SelectTrigger id="sp-relationship"><SelectValue placeholder={t("giving.sponsor.choose")} /></SelectTrigger>
                <SelectContent>
                  {RELATIONSHIPS.map((r) => <SelectItem key={r} value={r}>{t(`giving.relationship.${r}`)}</SelectItem>)}
                </SelectContent>
              </Select>
              {value.relationship === "other" && (
                <Input id="sp-relationship-other" aria-label={t("giving.sponsor.relationshipOther")} placeholder={t("giving.sponsor.relationshipOther")} maxLength={100} value={value.relationshipOther} onChange={(e) => set({ relationshipOther: e.target.value })} />
              )}
            </div>
          </div>
        </CardContent>
      </Card>

      <Card className="border-primary/30 bg-primary/5">
        <CardContent className="p-4 sm:p-6 space-y-4">
          <h3 className="flex items-center gap-2 font-semibold text-foreground"><HeartHandshake className="h-5 w-5 text-primary" aria-hidden="true" />{t("giving.sponsor.pledgeTitle")}</h3>
          <div className="space-y-1.5">
            <Label htmlFor="sp-percent">{t("giving.sponsor.percent")} *</Label>
            <Select value={String(percent)} onValueChange={(v) => set(Number(v) === percent ? { percent: Number(v) } : { percent: Number(v), responsible: false })}>
              <SelectTrigger id="sp-percent" className="bg-background sm:max-w-sm"><SelectValue /></SelectTrigger>
              <SelectContent>
                {percentOptions(minPercent).map((p) => (
                  <SelectItem key={p} value={String(p)}>
                    {tuition ? t("giving.sponsor.percentAmount", { percent: p, amount: moneyText(shareCents(tuition.amountCents, p), tuition.currency) }) : `${p}%`}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p className="text-xs text-muted-foreground">{t("giving.sponsor.percentHint", { percent: minPercent })}</p>
          </div>
          <label htmlFor="sp-responsible" className="flex cursor-pointer items-start gap-3 rounded-xl border border-border bg-background p-3">
            <Checkbox id="sp-responsible" className="mt-0.5" checked={value.responsible} onCheckedChange={(v) => set({ responsible: v === true })} />
            <span className="text-sm text-foreground">
              {tuition
                ? t("giving.sponsor.responsibleAmount", { percent, student, school: schoolName, amount: moneyText(shareCents(tuition.amountCents, percent), tuition.currency) })
                : t("giving.sponsor.responsible", { percent, student, school: schoolName })}
            </span>
          </label>
        </CardContent>
      </Card>

      {tried && missing && <p className="text-sm text-destructive" role="alert" data-testid="sponsor-missing">{t(`giving.sponsor.missing.${missing}`)}</p>}
      <div className="flex justify-between gap-3 pt-2">
        <Button variant="outline" onClick={onBack}><ArrowLeft className="mr-2 h-4 w-4" />{t("common.back")}</Button>
        <Button
          data-testid="sponsor-continue"
          onClick={() => {
            setTried(true);
            if (!missing) return onContinue();
            // To the box the message is about, for the keyboard and a screen reader.
            document.getElementById(boxOf(missing, value))?.focus();
          }}
        >
          {t("common.continue")}<ArrowRight className="ml-2 h-4 w-4" />
        </Button>
      </div>
    </div>
  );
}
