import { HeartHandshake } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import type { StatementSponsorship } from "@/lib/giving";
import { money } from "@/components/accounting/shared";
import { t } from "@/i18n";

/** Who promised to pay a share of this tuition; shown to the school, the student, their parents and the sponsor. */
export function SponsorshipNote({ sponsorships }: { sponsorships?: StatementSponsorship[] }) {
  if (!sponsorships?.length) return null;
  return (
    <Card className="border-primary/30 bg-primary/5" data-testid="sponsorship-note">
      <CardContent className="space-y-3 p-4">
        {sponsorships.map((s) => (
          <div key={s.applicationId} className="flex items-start gap-3 text-sm">
            <HeartHandshake className="mt-0.5 h-5 w-5 shrink-0 text-primary" aria-hidden="true" />
            <div className="min-w-0">
              <p className="font-semibold break-words">{s.mine ? t("giving.statement.mine", { percent: s.percent }) : t("giving.statement.by", { sponsor: s.sponsorName, percent: s.percent })}</p>
              <p className="text-muted-foreground break-words">
                {s.shareCents != null && s.tuitionCents != null
                  ? t("giving.statement.amount", { share: money(s.shareCents, s.currency), tuition: money(s.tuitionCents, s.currency) })
                  : t("giving.statement.noPrice")}
                {s.programName ? ` ${s.programName}.` : ""}
              </p>
            </div>
          </div>
        ))}
      </CardContent>
    </Card>
  );
}
