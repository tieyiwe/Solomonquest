import { useEffect, useState, useCallback, useRef } from "react";
import { useSubmissionId } from "@/lib/submissionId";
import { AdminLayout } from "@/components/layout/AdminLayout";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { supabase } from "@/lib/supabase";
import { toast } from "sonner";
import {
  Wallet,
  TrendingUp,
  TrendingDown,
  DollarSign,
  Plus,
  Download,
  Trash2,
  Pencil,
  Receipt,
} from "lucide-react";
import { EmptyState, LoadFailed } from "@/components/common/States";
import { HelpLink } from "@/help/components/HelpLink";
import { StudentBalancesTab } from "@/components/accounting/StudentBalancesTab";
import { PaymentInstructionsCard } from "@/components/accounting/PaymentInstructionsCard";
import { ZelleSetupCard } from "@/components/payments/zelle/ZelleSetupCard";
import { ZelleQueue, useZellePending } from "@/components/payments/zelle/ZelleQueue";
import { DisputesTab, useDisputes } from "@/components/accounting/DisputesTab";
import { methodLabel, todayLocal } from "@/components/accounting/shared";
import { CardPaymentsCard } from "@/components/accounting/PaymentOptions";
import { useAuth } from "@/contexts/AuthContext";
import { getLocale, t } from "@/i18n";
import { formatMoneyCents } from "@/i18n/format";
import { CURRENCIES } from "@/lib/admissions";
import { useLatest } from "@/lib/latest";

async function apiFetch(path: string, options: RequestInit = {}) {
  const {
    data: { session },
  } = await supabase.auth.getSession();
  return fetch(path, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${session?.access_token}`,
      ...(options.headers ?? {}),
    },
  });
}

async function apiDownload(path: string, filename: string) {
  const res = await apiFetch(path);
  if (!res.ok) {
    toast.error(t("accounting.page.exportFailed"));
    return;
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

/** An amount in its own currency (the P&L is one per currency, never added across them). */
function money(cents: number, currency = "usd"): string {
  if (getLocale() !== "en" || currency.toLowerCase() !== "usd") return formatMoneyCents(cents, currency);
  return `$${(cents / 100).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/** One currency's P&L (GET /accounting/summary `currencies`). */
interface CurrencySummary {
  currency?: string;
  revenueCents: number;
  expensesCents: number;
  netCents: number;
  tuitionCollectedCents?: number;
  refundsCents?: number;
  discountsCents?: number;
  expensesByCategory: { category: string; amountCents: number }[];
  /** Tuition vs "Application fees" (older servers don't send it). */
  revenueByCategory?: { category: string; amountCents: number }[];
  /** Revenue by payment method (cash, Zelle, online card, ...); newer servers only. */
  revenueByMethod?: { method: string; label: string; amountCents: number }[];
  monthly: { month: string; revenueCents: number; expensesCents: number; netCents: number }[];
}

interface Summary extends CurrencySummary {
  from: string;
  to: string;
  /** One P&L per currency (newer servers); older ones send only the top-level figures. */
  currencies?: CurrencySummary[];
}

interface Expense {
  id: string;
  category: string;
  description: string;
  amountCents: number;
  currency?: string;
  expenseDate: string;
  createdByName: string | null;
  createdAt: string;
}

function ymd(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

// Local calendar dates: `new Date(y, m, 1).toISOString()` shifts to the
// previous day for anyone east of UTC.
function defaultRange() {
  const now = new Date();
  return { from: ymd(new Date(now.getFullYear(), now.getMonth() - 11, 1)), to: ymd(now) };
}

const EXPENSE_CATEGORIES = ["payroll", "facilities", "supplies", "software", "marketing", "other"];

/** Expense categories are stored as these values; anything else is shown as saved. */
function categoryLabel(c: string): string {
  return EXPENSE_CATEGORIES.includes(c) ? t(`accounting.expenseCategory.${c}`) : c;
}

/** Stored category as shown in badges (English shows the stored value as is). */
function categoryText(c: string): string {
  return getLocale() === "en" ? c : categoryLabel(c);
}

/** Revenue categories come from the server in English. */
function revenueCategoryLabel(c: string): string {
  if (c === "Tuition") return t("accounting.page.catTuition");
  if (c === "Application fees") return t("accounting.page.catApplicationFees");
  if (c === "Admission payments") return t("accounting.page.catAdmissionPayments");
  if (c === "Donations") return t("accounting.page.catDonations");
  return c;
}

export default function AdminAccounting() {
  const { user } = useAuth();
  const schoolId = (user?.schoolId ?? (user as any)?.school_id) || "";
  // ?tab=students|expenses|zelle|disputes|settings opens that tab (links from the dashboard).
  const [tab, setTab] = useState(() => {
    const q = new URLSearchParams(window.location.search).get("tab");
    return q && ["overview", "students", "expenses", "zelle", "disputes", "settings"].includes(q) ? q : "overview";
  });
  // Opened by a link on a phone, the tab in use can be outside the sideways-scrolling row.
  const tabsRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const row = tabsRef.current;
    const on = row?.querySelector<HTMLElement>('[role="tab"][data-state="active"]');
    if (row && on) row.scrollLeft = on.offsetLeft - (row.clientWidth - on.offsetWidth) / 2;
  }, [tab]);
  const zellePending = useZellePending();
  const openDisputes = useDisputes().data?.openCount ?? 0;
  const zelleCount = zellePending.data?.pendingCount ?? 0;
  const [range, setRange] = useState(defaultRange());
  const [categoryFilter, setCategoryFilter] = useState("all");
  const [summary, setSummary] = useState<Summary | null>(null);
  const [summaryLoading, setSummaryLoading] = useState(true);

  const [expenses, setExpenses] = useState<Expense[]>([]);
  const [expensesLoading, setExpensesLoading] = useState(true);
  const [expenseDialogOpen, setExpenseDialogOpen] = useState(false);
  const [editingExpense, setEditingExpense] = useState<Expense | null>(null);
  const [expenseForm, setExpenseForm] = useState({ category: "other", description: "", amount: "", currency: "usd", date: todayLocal() });
  const [savingExpense, setSavingExpense] = useState(false);
  const submission = useSubmissionId();

  // A failed read is said: "no expenses in this range", or the figures of the
  // dates chosen before, would be taken for the truth.
  const [summaryFailed, setSummaryFailed] = useState(false);
  const [expensesFailed, setExpensesFailed] = useState(false);

  const latestSummary = useLatest(), latestExpenses = useLatest();
  const fetchSummary = useCallback(async () => {
    const stillWanted = latestSummary();
    setSummaryLoading(true);
    setSummaryFailed(false);
    try {
      const res = await apiFetch(`/api/accounting/summary?from=${range.from}&to=${range.to}`);
      const answer = res.ok ? await res.json() : null;
      if (!stillWanted()) return;
      if (answer) setSummary(answer);
      else setSummaryFailed(true);
    } catch {
      if (stillWanted()) setSummaryFailed(true);
    } finally {
      if (stillWanted()) setSummaryLoading(false);
    }
  }, [range.from, range.to, latestSummary]);

  const fetchExpenses = useCallback(async () => {
    const stillWanted = latestExpenses();
    setExpensesLoading(true);
    setExpensesFailed(false);
    try {
      const cat = categoryFilter !== "all" ? `&category=${encodeURIComponent(categoryFilter)}` : "";
      const res = await apiFetch(`/api/accounting/expenses?from=${range.from}&to=${range.to}${cat}`);
      const answer = res.ok ? await res.json() : null;
      if (!stillWanted()) return;
      if (answer) setExpenses(answer);
      else setExpensesFailed(true);
    } catch {
      if (stillWanted()) setExpensesFailed(true);
    } finally {
      if (stillWanted()) setExpensesLoading(false);
    }
  }, [range.from, range.to, categoryFilter, latestExpenses]);

  useEffect(() => {
    fetchSummary();
    fetchExpenses();
  }, [fetchSummary, fetchExpenses]);

  function openNewExpense() {
    setEditingExpense(null);
    // The school's main currency (the P&L's first) unless the admin picks another.
    setExpenseForm({ category: "other", description: "", amount: "", currency: (summary?.currency || "usd").toLowerCase(), date: todayLocal() });
    setExpenseDialogOpen(true);
  }

  function openEditExpense(e: Expense) {
    setEditingExpense(e);
    setExpenseForm({ category: e.category, description: e.description, amount: (e.amountCents / 100).toFixed(2), currency: (e.currency || "usd").toLowerCase(), date: e.expenseDate });
    setExpenseDialogOpen(true);
  }

  async function saveExpense() {
    const amountCents = Math.round(parseFloat(expenseForm.amount) * 100);
    if (!expenseForm.description.trim() || isNaN(amountCents) || amountCents < 0) {
      toast.error(t("accounting.page.enterDescAmount"));
      return;
    }
    setSavingExpense(true);
    const expense = { category: expenseForm.category, description: expenseForm.description, amountCents, currency: expenseForm.currency, expenseDate: expenseForm.date };
    try {
      const res = await apiFetch(editingExpense ? `/api/accounting/expenses/${editingExpense.id}` : "/api/accounting/expenses", {
        method: editingExpense ? "PUT" : "POST",
        body: JSON.stringify(editingExpense ? expense : { ...expense, requestId: submission.idFor(expense) }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        toast.error(data.error ?? t("accounting.page.saveExpenseFailed"));
        return;
      }
      toast.success(editingExpense ? t("accounting.page.expenseUpdated") : t("accounting.page.expenseAdded"));
      submission.done();
      setExpenseDialogOpen(false);
      fetchExpenses();
      fetchSummary();
    } catch {
      toast.error(t("accounting.page.saveExpenseFailed"));
    } finally {
      setSavingExpense(false);
    }
  }

  async function deleteExpense(id: string) {
    const res = await apiFetch(`/api/accounting/expenses/${id}`, { method: "DELETE" });
    if (!res.ok) {
      toast.error(t("accounting.page.deleteExpenseFailed"));
      return;
    }
    toast.success(t("accounting.page.expenseDeleted"));
    fetchExpenses();
    fetchSummary();
  }

  return (
    <AdminLayout>
      <div className="space-y-8 sq-wrap-buttons">
        <div className="flex flex-col gap-5 lg:flex-row lg:items-end lg:justify-between">
          <div className="min-w-0">
            <h1>{t("accounting.page.title")}</h1>
            <p className="text-muted-foreground">{t("accounting.page.subtitle")}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <HelpLink slug="admin-accounting" label={t("accounting.page.howItWorks")} />
            <Button variant="outline" size="sm" onClick={() => apiDownload(`/api/accounting/export/payments?from=${range.from}&to=${range.to}`, t("accounting.page.ledgerCsv"))}>
              <Download className="h-4 w-4 mr-1.5" />
              {t("accounting.page.exportPayments")}
            </Button>
            <Button variant="outline" size="sm" onClick={() => apiDownload(`/api/accounting/export/expenses?from=${range.from}&to=${range.to}`, t("accounting.page.expensesCsv"))}>
              <Download className="h-4 w-4 mr-1.5" />
              {t("accounting.page.exportExpenses")}
            </Button>
          </div>
        </div>

        <Tabs value={tab} onValueChange={setTab}>
          <div ref={tabsRef} className="relative overflow-x-auto -mx-1 px-1">
            <TabsList>
              <TabsTrigger value="overview">{t("accounting.page.tabOverview")}</TabsTrigger>
              <TabsTrigger value="students">{t("accounting.page.tabStudents")}</TabsTrigger>
              <TabsTrigger value="expenses">{t("accounting.page.tabExpenses")}</TabsTrigger>
              <TabsTrigger value="zelle" data-testid="tab-zelle">
                {t("zelle.queue.tab")}
                {zelleCount > 0 && (
                  <span className="ml-1.5 inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-gold px-1.5 text-[11px] font-semibold text-gold-foreground" data-testid="tab-zelle-count">
                    {zelleCount}
                  </span>
                )}
              </TabsTrigger>
              <TabsTrigger value="disputes" data-testid="tab-disputes">
                {t("accounting.disputes.tab")}
                {openDisputes > 0 && (
                  <span className="ml-1.5 inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-gold px-1.5 text-[11px] font-semibold text-gold-foreground">
                    {openDisputes}
                  </span>
                )}
              </TabsTrigger>
              <TabsTrigger value="settings">{t("accounting.page.tabSettings")}</TabsTrigger>
            </TabsList>
          </div>

          {(tab === "overview" || tab === "expenses") && (
            <div className="flex flex-wrap items-end gap-3 mt-4" data-testid="date-range">
              <div>
                <Label htmlFor="acc-from">{t("accounting.page.from")}</Label>
                <Input id="acc-from" type="date" value={range.from} max={range.to} onChange={(e) => e.target.value && setRange((r) => ({ ...r, from: e.target.value }))} className="w-[160px]" />
              </div>
              <div>
                <Label htmlFor="acc-to">{t("accounting.page.to")}</Label>
                <Input id="acc-to" type="date" value={range.to} min={range.from} onChange={(e) => e.target.value && setRange((r) => ({ ...r, to: e.target.value }))} className="w-[160px]" />
              </div>
              {tab === "expenses" && (
                <div>
                  <Label htmlFor="acc-cat">{t("accounting.page.category")}</Label>
                  <Select value={categoryFilter} onValueChange={setCategoryFilter}>
                    <SelectTrigger id="acc-cat" className="w-[160px]"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="all">{t("accounting.page.allCategories")}</SelectItem>
                      {EXPENSE_CATEGORIES.map((c) => <SelectItem key={c} value={c}>{categoryLabel(c)}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </div>
              )}
            </div>
          )}

          <TabsContent value="overview" className="space-y-4 mt-4">
            {summaryLoading ? (
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <Skeleton className="h-28" />
                <Skeleton className="h-28" />
                <Skeleton className="h-28" />
              </div>
            ) : summaryFailed ? (
              <LoadFailed onRetry={() => void fetchSummary()} />
            ) : summary ? (
              (summary.currencies?.length ? summary.currencies : [summary]).map((pl, i, all) => {
                const cur = (pl.currency || "usd").toLowerCase();
                return (
              <section key={cur} className="space-y-4" data-testid={`pl-${cur}`} aria-label={all.length > 1 ? t("accounting.page.inCurrency", { currency: cur.toUpperCase() }) : undefined}>
                {all.length > 1 && <h2 className="text-lg font-semibold pt-2" data-testid="pl-currency-heading">{t("accounting.page.inCurrency", { currency: cur.toUpperCase() })}</h2>}
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                  <Card>
                    <CardContent className="pt-6">
                      <div className="flex items-center gap-2 text-muted-foreground text-sm mb-1">
                        <TrendingUp className="h-4 w-4 text-success" /> {t("accounting.page.tuitionRevenue")}
                      </div>
                      <div className="sq-numeral text-[2.2rem] text-foreground" data-testid="pl-revenue">{money(pl.revenueCents, cur)}</div>
                      {pl.revenueByCategory && pl.revenueByCategory.some((c) => c.amountCents > 0) && (
                        <ul className="mt-2 space-y-0.5 text-xs text-muted-foreground" data-testid="revenue-by-category">
                          {pl.revenueByCategory.map((c) => (
                            <li key={c.category} className="flex justify-between gap-2">
                              <span>{revenueCategoryLabel(c.category)}</span>
                              <span className="tabular-nums">{money(c.amountCents, cur)}</span>
                            </li>
                          ))}
                        </ul>
                      )}
                      {pl.revenueByMethod && pl.revenueByMethod.length > 0 && (
                        <ul className="mt-2 space-y-0.5 border-t border-border/60 pt-2 text-xs text-muted-foreground" data-testid="revenue-by-method" aria-label={t("zelle.revenueByMethod")}>
                          {pl.revenueByMethod.map((m) => (
                            <li key={m.method} className="flex justify-between gap-2">
                              <span>{methodLabel(m.method)}</span>
                              <span className="tabular-nums">{money(m.amountCents, cur)}</span>
                            </li>
                          ))}
                        </ul>
                      )}
                      {(pl.refundsCents ?? 0) > 0 && (
                        <p className="text-xs text-muted-foreground mt-1">
                          {t("accounting.page.tuitionNet", { collected: money(pl.tuitionCollectedCents ?? pl.revenueCents, cur), refunded: money(pl.refundsCents ?? 0, cur) })}
                        </p>
                      )}
                      {(pl.discountsCents ?? 0) > 0 && (
                        <p className="text-xs text-muted-foreground">{t("accounting.page.discountsNote", { amount: money(pl.discountsCents ?? 0, cur) })}</p>
                      )}
                    </CardContent>
                  </Card>
                  <Card>
                    <CardContent className="pt-6">
                      <div className="flex items-center gap-2 text-muted-foreground text-sm mb-1">
                        <TrendingDown className="h-4 w-4 text-destructive" /> {t("accounting.page.expenses")}
                      </div>
                      <div className="sq-numeral text-[2.2rem] text-foreground">{money(pl.expensesCents, cur)}</div>
                    </CardContent>
                  </Card>
                  <Card>
                    <CardContent className="pt-6">
                      <div className="flex items-center gap-2 text-muted-foreground text-sm mb-1">
                        <DollarSign className="h-4 w-4 text-primary" /> {t("accounting.page.net")}
                      </div>
                      <div className={`sq-numeral text-[2.2rem] ${pl.netCents >= 0 ? "text-success" : "text-destructive"}`}>{money(pl.netCents, cur)}</div>
                    </CardContent>
                  </Card>
                </div>

                <Card>
                  <CardHeader>
                    <CardTitle className="text-base">{t("accounting.page.monthlyTrend")}</CardTitle>
                  </CardHeader>
                  <CardContent>
                    {pl.monthly.length === 0 ? (
                      <p className="text-sm text-muted-foreground">{t("accounting.page.noActivity")}</p>
                    ) : (
                      <div className="space-y-2">
                        {pl.monthly.map((m) => {
                          const max = Math.max(...pl.monthly.map((x) => Math.max(x.revenueCents, x.expensesCents)), 1);
                          return (
                            <div key={m.month} className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] sm:grid-cols-[80px_1fr_1fr] items-center gap-x-3 gap-y-1 text-xs">
                              <span className="col-span-2 text-muted-foreground sm:col-span-1">{m.month}</span>
                              <div className="flex min-w-0 flex-wrap items-center gap-2">
                                <div className="h-2 max-w-full rounded-full bg-success" style={{ width: `${(m.revenueCents / max) * 100}%`, minWidth: m.revenueCents ? "4px" : 0 }} />
                                <span className="text-success tabular-nums">{money(m.revenueCents, cur)}</span>
                              </div>
                              <div className="flex min-w-0 flex-wrap items-center gap-2">
                                <div className="h-2 max-w-full rounded-full bg-destructive" style={{ width: `${(m.expensesCents / max) * 100}%`, minWidth: m.expensesCents ? "4px" : 0 }} />
                                <span className="text-destructive tabular-nums">{money(m.expensesCents, cur)}</span>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </CardContent>
                </Card>

                <Card>
                  <CardHeader>
                    <CardTitle className="text-base">{t("accounting.page.byCategory")}</CardTitle>
                  </CardHeader>
                  <CardContent>
                    {pl.expensesByCategory.length === 0 ? (
                      <p className="text-sm text-muted-foreground">{t("accounting.page.noExpensesRange")}</p>
                    ) : (
                      <div className="flex flex-wrap gap-2">
                        {pl.expensesByCategory.map((c) => (
                          <Badge key={c.category} variant="outline" className="text-sm py-1">
                            {categoryText(c.category)}: {money(c.amountCents, cur)}
                          </Badge>
                        ))}
                      </div>
                    )}
                  </CardContent>
                </Card>
              </section>
                );
              })
            ) : null}
          </TabsContent>

          <TabsContent value="expenses" className="space-y-4 mt-4">
            <div className="flex justify-end">
              <Button size="sm" onClick={openNewExpense}>
                <Plus className="h-4 w-4 mr-1.5" />
                {t("accounting.page.addExpense")}
              </Button>
            </div>
            <Card>
              <CardContent className="pt-6">
                {expensesLoading ? (
                  <Skeleton className="h-40" />
                ) : expensesFailed ? (
                  <LoadFailed onRetry={() => void fetchExpenses()} />
                ) : expenses.length === 0 ? (
                  <EmptyState compact icon={Receipt} title={t("accounting.page.emptyTitle")} description={t("accounting.page.emptyDesc")} />
                ) : (
                  <div className="overflow-x-auto">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>{t("accounting.page.date")}</TableHead>
                        <TableHead>{t("accounting.page.category")}</TableHead>
                        <TableHead>{t("accounting.page.description")}</TableHead>
                        <TableHead className="text-right">{t("accounting.page.amount")}</TableHead>
                        <TableHead>{t("accounting.page.addedBy")}</TableHead>
                        <TableHead className="text-right">{t("accounting.page.actions")}</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {expenses.map((e) => (
                        <TableRow key={e.id}>
                          <TableCell>{e.expenseDate}</TableCell>
                          <TableCell>
                            <Badge variant="outline">{categoryText(e.category)}</Badge>
                          </TableCell>
                          <TableCell>{e.description}</TableCell>
                          <TableCell className="text-destructive font-medium text-right tabular-nums">{money(e.amountCents, e.currency || "usd")}</TableCell>
                          <TableCell className="text-muted-foreground text-sm">{e.createdByName || "—"}</TableCell>
                          <TableCell className="text-right">
                            <Button aria-label={t("common.edit")} variant="ghost" size="icon" onClick={() => openEditExpense(e)}>
                              <Pencil className="h-4 w-4" />
                            </Button>
                            <Button aria-label={t("common.delete")} variant="ghost" size="icon" onClick={() => deleteExpense(e.id)}>
                              <Trash2 className="h-4 w-4 text-destructive" />
                            </Button>
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                  </div>
                )}
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="students" className="mt-4">
            <StudentBalancesTab onDataChanged={fetchSummary} onOpenSettings={() => setTab("settings")} />
          </TabsContent>

          <TabsContent value="zelle" className="mt-4">
            {tab === "zelle" && <ZelleQueue onChanged={() => { zellePending.refetch(); fetchSummary(); }} />}
          </TabsContent>

          <TabsContent value="disputes" className="mt-4">
            {tab === "disputes" && <DisputesTab />}
          </TabsContent>

          <TabsContent value="settings" className="mt-4 space-y-6">
            <div>
              <h2 className="text-base font-semibold">{t("accounting.payOptions.settingsTitle")}</h2>
              <p className="text-sm text-muted-foreground">{t("accounting.payOptions.settingsHint")}</p>
            </div>
            <ZelleSetupCard />
            <div className="max-w-2xl">
              <PaymentInstructionsCard />
            </div>
            {schoolId && (
              <div className="max-w-2xl">
                <CardPaymentsCard schoolId={schoolId} />
              </div>
            )}
          </TabsContent>
        </Tabs>
      </div>

      <Dialog open={expenseDialogOpen} onOpenChange={setExpenseDialogOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{editingExpense ? t("accounting.page.editExpense") : t("accounting.page.addExpense")}</DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <div>
              <Label htmlFor="adminaccounting-category">{t("accounting.page.category")}</Label>
              <Select value={expenseForm.category} onValueChange={(v) => setExpenseForm((f) => ({ ...f, category: v }))}>
                <SelectTrigger id="adminaccounting-category">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {EXPENSE_CATEGORIES.map((c) => <SelectItem key={c} value={c}>{categoryLabel(c)}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label htmlFor="adminaccounting-description">{t("accounting.page.description")}</Label>
              <Input id="adminaccounting-description" value={expenseForm.description} onChange={(e) => setExpenseForm((f) => ({ ...f, description: e.target.value }))} placeholder={t("accounting.page.descPlaceholder")} />
            </div>
            <div className="grid grid-cols-2 gap-4">
              <div>
                <Label htmlFor="adminaccounting-amount">{t("accounting.page.amount")}</Label>
                <Input id="adminaccounting-amount" type="number" step="0.01" min="0" value={expenseForm.amount} onChange={(e) => setExpenseForm((f) => ({ ...f, amount: e.target.value }))} />
              </div>
              <div>
                <Label htmlFor="adminaccounting-currency">{t("accounting.page.currency")}</Label>
                <Select value={expenseForm.currency} onValueChange={(v) => setExpenseForm((f) => ({ ...f, currency: v }))}>
                  <SelectTrigger id="adminaccounting-currency"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {CURRENCIES.map((c) => <SelectItem key={c} value={c}>{c.toUpperCase()}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label htmlFor="adminaccounting-date">{t("accounting.page.date")}</Label>
                <Input id="adminaccounting-date" type="date" value={expenseForm.date} onChange={(e) => setExpenseForm((f) => ({ ...f, date: e.target.value }))} />
              </div>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setExpenseDialogOpen(false)}>{t("common.cancel")}</Button>
            <Button onClick={saveExpense} disabled={savingExpense}>{savingExpense ? t("accounting.page.savingDots") : t("common.save")}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </AdminLayout>
  );
}
