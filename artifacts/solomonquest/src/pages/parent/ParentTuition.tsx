import { useEffect, useState } from "react";
import { Link, useSearch } from "wouter";
import { useQuery } from "@tanstack/react-query";
import { ParentLayout } from "@/components/layout/ParentLayout";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { ArrowLeft, Wallet } from "lucide-react";
import { apiJson, itemLabel, type StatementPayload } from "@/components/accounting/shared";
import { formatMoneyCents, formatPattern } from "@/i18n/format";
import { LoadFailed } from "@/components/common/States";
import { t } from "@/i18n";
import { SponsorshipNote } from "@/components/giving/SponsorshipNote";
import { BalanceSummary, FlexibleBalanceNote, PaymentHistory, PaymentInstructions } from "@/components/accounting/TuitionStatementView";
import { ZellePayPanel } from "@/components/payments/zelle/ZellePayPanel";

interface Child {
  id: string;
  firstName: string | null;
  lastName: string | null;
}

/** "12 Mar 2026" in the reader's language; date-only values stay on their calendar day. */
function day(value: string | null | undefined): string {
  if (!value) return "—";
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  const d = m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : new Date(value);
  if (Number.isNaN(d.getTime())) return value;
  return formatPattern(d, "d MMM yyyy");
}
const money = (cents: number | null | undefined, currency?: string | null) => formatMoneyCents(cents, currency || "usd");

const ITEM_STATUS: Record<string, string> = { paid: "parent.tuition.status.paid", partial: "parent.tuition.status.partial", pending: "parent.tuition.status.pending" };

/** A parent's view of each linked student's balance, schedule and receipts. */
export default function ParentTuition() {
  const search = useSearch();
  const [children, setChildren] = useState<Child[] | null>(null);
  const [childId, setChildId] = useState<string | null>(new URLSearchParams(search).get("student"));

  const [childrenFailed, setChildrenFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    setChildrenFailed(false);
    apiJson<Child[]>("/api/parents/my-children")
      .then((kids) => {
        setChildren(kids);
        setChildId((cur) => (cur && kids.some((k) => k.id === cur) ? cur : kids[0]?.id ?? null));
      })
      .catch(() => setChildrenFailed(true));
  }, [attempt]);

  // Always fresh (staleTime 0): a payment the school records or a Zelle
  // report it confirms shows as soon as the parent comes back to the page.
  const statementQuery = useQuery<StatementPayload>({
    queryKey: ["tuition-statement", childId],
    queryFn: () => apiJson<StatementPayload>(`/api/tuition/students/${childId}/statement`),
    enabled: !!childId,
    staleTime: 0,
    retry: false,
  });
  const data = statementQuery.data ?? null;
  // A statement that is on screen stays when reading it again fails (the Zelle form under it may be half filled in).
  const failed = statementQuery.isError && !data;

  const child = children?.find((c) => c.id === childId);
  const name = child ? `${child.firstName ?? ""} ${child.lastName ?? ""}`.trim() : "";

  return (
    <ParentLayout>
      <div className="space-y-5 sq-wrap-buttons">
        <Link href="/dashboard/parent" className="max-md:hidden inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
          <ArrowLeft className="h-4 w-4" /> {t("parent.tuition.back")}
        </Link>
        <div>
          <h1 className="text-2xl font-bold flex items-center gap-2"><Wallet className="h-6 w-6 text-primary" />{t("parent.tuition.title")}</h1>
          <p className="text-muted-foreground text-sm">{name ? t("parent.tuition.subtitleFor", { name }) : t("parent.tuition.subtitle")}</p>
        </div>
        {children && children.length > 1 && (
          <div className="flex flex-wrap gap-2" role="tablist" aria-label={t("parent.tuition.chooseStudent")}>
            {children.map((c) => (
              <Button key={c.id} size="sm" variant={c.id === childId ? "default" : "outline"} onClick={() => setChildId(c.id)} role="tab" aria-selected={c.id === childId}>
                {c.firstName} {c.lastName}
              </Button>
            ))}
          </div>
        )}
        {childrenFailed ? (
          <LoadFailed onRetry={() => setAttempt((n) => n + 1)} />
        ) : children && children.length === 0 ? (
          <Card><CardContent className="py-10 text-center text-muted-foreground">{t("parent.tuition.noChildren")}</CardContent></Card>
        ) : failed ? (
          <LoadFailed onRetry={() => void statementQuery.refetch()} />
        ) : !data ? (
          <div className="space-y-3"><Skeleton className="h-24" /><Skeleton className="h-48" /></div>
        ) : data.statement.items.length === 0 && data.sponsorships?.length ? (
          <SponsorshipNote sponsorships={data.sponsorships} />
        ) : data.statement.items.length === 0 && data.entries.length === 0 ? (
          <Card><CardContent className="py-10 text-center text-muted-foreground">{name ? t("parent.tuition.noTuitionFor", { name }) : t("parent.tuition.noTuitionThis")}</CardContent></Card>
        ) : (
          <>
            <SponsorshipNote sponsorships={data.sponsorships} />
            <BalanceSummary data={data} />
            <FlexibleBalanceNote data={data} parent />
            <PaymentInstructions data={data} />
            {childId && <ZellePayPanel key={childId} purpose="tuition" studentId={childId} onChanged={() => statementQuery.refetch()} />}
            <Card>
              <CardHeader className="pb-2"><CardTitle className="text-base">{t("parent.tuition.schedule")}</CardTitle></CardHeader>
              <CardContent>
                <ul className="divide-y rounded-md border text-sm">
                  {data.statement.items.map((i) => (
                    <li key={i.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                      <div className="min-w-0">
                        <p className="font-medium">{itemLabel(i)}</p>
                        {i.flexible && <p className="text-xs text-primary">{t("parent.tuition.flexibleItem")}</p>}
                        <p className={`text-xs ${i.overdue ? "text-destructive" : "text-muted-foreground"}`}>{i.dueDate ? t(i.flexible ? "parent.tuition.dueBy" : "parent.tuition.due", { date: day(i.dueDate) }) : ""}{i.overdue ? t("parent.tuition.overdueSuffix") : ""}</p>
                      </div>
                      <div className="flex min-w-0 flex-wrap items-center gap-2">
                        <span className="tabular-nums">{money(i.amountCents, i.currency)}</span>
                        <Badge variant={i.status === "paid" ? "default" : "outline"}>
                          {ITEM_STATUS[i.status] ? t(ITEM_STATUS[i.status]) : undefined}{i.status === "partial" ? t("parent.tuition.leftSuffix", { amount: money(i.remainingCents, i.currency) }) : ""}
                        </Badge>
                      </div>
                    </li>
                  ))}
                </ul>
              </CardContent>
            </Card>
            <PaymentHistory data={data} />
          </>
        )}
      </div>
    </ParentLayout>
  );
}
