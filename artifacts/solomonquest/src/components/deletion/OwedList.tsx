import { AlertTriangle } from "lucide-react";
import { formatMoneyCents } from "@/i18n/format";
import { t } from "@/i18n";

/** What stands in the way of a deletion (api-server lib/moneyOwed.ts). */
export interface Owed {
  kind: "balance" | "credit" | "held" | "refund" | "dispute" | "unchecked";
  currency: string;
  count: number;
  cents?: number;
  people?: string[];
  schoolId?: string;
  schoolName?: string;
}

export function OwedList({ owed, of }: { owed: Owed[]; of: "school" | "person" }) {
  if (!owed.length) return null;
  const P = of === "school" ? "School" : "Person";
  return (
    <div role="alert" data-testid="money-owed" className="space-y-2 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-foreground">
      <p className="flex items-center gap-2 font-semibold">
        <AlertTriangle className="h-4 w-4 shrink-0 text-destructive" aria-hidden="true" />
        {t(`records.owed.title${P}`)}
      </p>
      <ul className="list-disc space-y-1 pl-5">
        {owed.map((o) => (
          <li key={`${o.schoolId ?? ""} ${o.kind} ${o.currency}`} data-testid={`money-owed-${o.kind}`}>
            {o.schoolName ? `${o.schoolName}: ` : ""}
            {t(`records.owed.kinds.${o.kind}`)}
            {o.cents !== undefined && <strong> {formatMoneyCents(o.cents, o.currency)}</strong>}
            {o.count > 1 ? ` (${o.count})` : ""}
            {!!o.people?.length && <span className="block text-xs text-muted-foreground">{t("records.owed.people", { names: o.people.join(", ") + (o.count > o.people.length ? " …" : "") })}</span>}
          </li>
        ))}
      </ul>
      <p className="text-xs">{t(`records.owed.lead${P}`)}</p>
    </div>
  );
}
