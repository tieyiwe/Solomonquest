import { useState } from "react";
import { CheckCircle2, HeartHandshake, Loader2, Mail, Phone } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/admissions";
import { relationshipLabel, type Sponsor } from "@/lib/giving";
import { t } from "@/i18n";
import { formatDistance } from "@/i18n/format";

/** Who the sponsor is, how to reach them, and "I spoke with them" (needed before approving). */
export function SponsorContact({ sponsor, onChanged, showTitle = true }: { sponsor: Sponsor; onChanged: (s: Sponsor) => void; showTitle?: boolean }) {
  const [busy, setBusy] = useState(false);
  const setContacted = async (contacted: boolean) => {
    setBusy(true);
    try {
      onChanged(await api<Sponsor>(`/giving/sponsorships/${sponsor.applicationId}`, { method: "PATCH", body: JSON.stringify({ contacted }) }));
      toast.success(t(contacted ? "giving.admin.confirmedToast" : "giving.admin.unconfirmedToast"));
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="space-y-2 rounded-lg border border-primary/30 bg-primary/5 p-3" data-testid="sponsor-contact">
      {showTitle && <p className="flex items-center gap-1.5 text-sm font-medium"><HeartHandshake className="h-4 w-4 text-primary" aria-hidden="true" />{t("giving.admin.sponsorCard", { percent: sponsor.percent })}</p>}
      <div className="text-sm">
        <p className="font-medium text-foreground break-words">{sponsor.firstName} {sponsor.lastName} <span className="font-normal text-muted-foreground">({relationshipLabel(sponsor)})</span></p>
        <p className="mt-1 flex flex-wrap gap-x-4 gap-y-1">
          <a href={`tel:${sponsor.phone.replace(/[^\d+]/g, "")}`} className="inline-flex min-h-8 items-center gap-1.5 text-primary hover:underline"><Phone className="h-3.5 w-3.5" aria-hidden="true" />{sponsor.phone}</a>
          <a href={`mailto:${sponsor.email}`} className="inline-flex min-h-8 items-center gap-1.5 text-primary hover:underline break-all"><Mail className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />{sponsor.email}</a>
        </p>
      </div>
      {sponsor.endedAt ? (
        <p className="text-xs text-muted-foreground">{t("giving.admin.endedWhen", { when: formatDistance(sponsor.endedAt, { addSuffix: true }) })}</p>
      ) : sponsor.contactedAt ? (
        <div className="flex flex-wrap items-center gap-2">
          <p className="inline-flex items-center gap-1.5 text-xs font-medium text-success"><CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />{t("giving.admin.confirmedWhen", { when: formatDistance(sponsor.contactedAt, { addSuffix: true }) })}</p>
          {!sponsor.sponsorId && <Button size="sm" variant="ghost" className="h-8" disabled={busy} onClick={() => setContacted(false)}>{t("giving.admin.undo")}</Button>}
        </div>
      ) : (
        <>
          <p className="text-xs text-muted-foreground">{t("giving.admin.confirmHint")}</p>
          <Button size="sm" variant="outline" className="h-auto min-h-9 max-w-full whitespace-normal py-1.5 text-left" disabled={busy} onClick={() => setContacted(true)} data-testid="sponsor-confirm">
            {busy ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <CheckCircle2 className="mr-1.5 h-3.5 w-3.5" />}{t("giving.admin.confirm")}
          </Button>
        </>
      )}
    </div>
  );
}
