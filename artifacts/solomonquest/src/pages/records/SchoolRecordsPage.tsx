import { useState } from "react";
import { useSearch } from "wouter";
import { useQuery } from "@tanstack/react-query";
import { RoleLayout } from "@/components/layout/RoleLayout";
import { BackLink } from "@/components/layout/BackLink";
import { BookDownloads } from "@/components/deletion/SchoolBeforeDeletion";
import { KeptRecordsList, type KeptSchool } from "@/components/deletion/KeptRecords";
import { LoadFailed, LoadingRows } from "@/components/common/States";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/contexts/AuthContext";
import { apiJson } from "@/lib/apiClient";
import { formatDate, formatMoneyCents } from "@/i18n/format";
import { t } from "@/i18n";

type Row = Record<string, string | number | null | undefined>;

function One({ id }: { id: string }) {
  const [section, setSection] = useState<string | null>(null);
  const q = useQuery({
    queryKey: ["school-records", "one", id, section],
    queryFn: () => apiJson<KeptSchool & { section: string; rows: Row[]; total: number }>(`/api/school-records/${encodeURIComponent(id)}${section ? `?section=${section}` : ""}`),
    placeholderData: (before) => before,
    retry: 1,
  });
  if (q.isError && !q.data) return <LoadFailed onRetry={() => void q.refetch()} />;
  if (!q.data) return <LoadingRows rows={4} />;
  const r = q.data;
  const sections = Object.keys(r.counts).sort((a, b) => ORDER.indexOf(a) - ORDER.indexOf(b));
  const balances = r.section === "balances";
  const money = (cents: unknown, row: Row) => (cents === null || cents === undefined ? "" : formatMoneyCents(Number(cents), String(row.currency ?? "usd")));
  const cols: [string, (x: Row) => string][] = balances
    ? [["name", (x) => String(x.name ?? "")], ["billed", (x) => money(x.billedCents, x)], ["paid", (x) => money(x.paidCents, x)], ["balance", (x) => money(x.cents, x)]]
    : [
        ["date", (x) => (x.date ? formatDate(`${String(x.date)}T12:00:00`) : "")],
        ["name", (x) => [x.name, x.student && x.student !== x.name ? x.student : null].filter(Boolean).join(" · ")],
        ["what", (x) => [x.for, x.label, x.receipt].filter(Boolean).join(" · ")],
        ["amount", (x) => money(x.cents, x) + (x.status === "void" ? ` (${t("records.kept.void")})` : "") + (x.refundedCents ? ` (${t("records.kept.totals.refundedCents")}: ${money(x.refundedCents, x)})` : "")],
      ];
  return (
    <div className="space-y-5" data-testid="school-records-one">
      <div>
        <h1 className="break-words">{r.schoolName}</h1>
        <p className="mt-0.5 text-muted-foreground">
          {t("records.kept.deleted", { date: formatDate(r.deletedAt) })} · {t("records.kept.until", { date: formatDate(r.keptUntil) })}
        </p>
      </div>
      {r.totals.map((x) => (
        <dl key={x.currency} className="grid grid-cols-2 gap-3 sm:grid-cols-5">
          {["tuitionCents", "refundedCents", "feesCents", "donationsCents", "expensesCents"].map((k) => (
            <div key={k} className="rounded-lg border border-border bg-card p-3">
              <dt className="text-xs text-muted-foreground">{t(`records.kept.totals.${k}`)}</dt>
              <dd className="mt-0.5 break-words font-semibold text-foreground">{formatMoneyCents(Number(x[k]), x.currency)}</dd>
            </div>
          ))}
        </dl>
      ))}
      <section className="space-y-2">
        <h2 className="text-base font-semibold">{t("records.kept.download")}</h2>
        <BookDownloads url={(s) => `/api/school-records/${encodeURIComponent(id)}/export?section=${s}`} sections={sections} />
      </section>
      <section className="space-y-3">
        <div className="flex flex-wrap gap-2" role="group" aria-label={t("records.kept.title")}>
          {sections.map((s) => (
            <Button key={s} size="sm" className="min-h-9" variant={s === r.section ? "default" : "ghost"} aria-pressed={s === r.section} onClick={() => setSection(s)} data-testid={`school-records-tab-${s}`}>
              {t(`records.books.sections.${s}`)}
            </Button>
          ))}
        </div>
        <div className="overflow-x-auto rounded-lg border border-border bg-card">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-border text-left text-muted-foreground">
                {cols.map(([k]) => <th key={k} className="px-4 py-2 font-medium">{t(`records.kept.cols.${k}`)}</th>)}
              </tr>
            </thead>
            <tbody data-testid="school-records-rows">
              {r.rows.map((x, i) => (
                <tr key={i} className="border-b border-border/60 last:border-0">
                  {cols.map(([k, get]) => <td key={k} className="px-4 py-2 break-words">{get(x)}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {r.total > r.rows.length && <p className="text-xs text-muted-foreground">{t("records.kept.first", { shown: r.rows.length, total: r.total })}</p>}
      </section>
    </div>
  );
}

const ORDER = ["payments", "charges", "fees", "admission", "donations", "expenses", "balances", "disputes"];

/** The money records of deleted schools: a former owner's own, or all of them for a super admin. Works without a school. */
export default function SchoolRecordsPage() {
  const { user } = useAuth();
  const id = new URLSearchParams(useSearch()).get("id");
  const of = user?.role === "super_admin" ? "all" : "mine";
  return (
    <RoleLayout>
      <div className="mx-auto max-w-4xl space-y-6">
        <BackLink href={id ? "/school-records" : of === "all" ? "/super_admin" : "/profile"} label={id ? t(of === "all" ? "records.kept.all" : "records.kept.title") : t(of === "all" ? "nav.overview" : "nav.profile")} />
        {id ? (
          <One id={id} />
        ) : (
          <>
            <h1>{t("records.kept.title")}</h1>
            <KeptRecordsList of={of} />
          </>
        )}
      </div>
    </RoleLayout>
  );
}
