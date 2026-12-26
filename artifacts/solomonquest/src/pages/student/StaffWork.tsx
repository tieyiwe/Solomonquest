import type { ComponentType, ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "wouter";
import { Bell, BookOpenCheck, CalendarDays, CalendarRange, ChevronRight, Handshake, Mail, MessageSquare } from "lucide-react";
import { AnnouncementsPanel } from "@/components/AnnouncementsPanel";
import { LoadFailed } from "@/components/common/States";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { useAuth } from "@/contexts/AuthContext";
import { getLocale, t } from "@/i18n";
import { formatDate, formatDayShort, formatTime } from "@/i18n/format";
import { authedApi } from "@/lib/authedApi";
import { useMyFeatures } from "@/lib/roleFeatures";

/**
 * What a staff member (secretary, registrar, office assistant) comes for:
 * messages waiting, the coming week, the terms, the procedures of their role
 * and the help they asked for. Everything here is a page they could open
 * already; a feature their school switched off is not shown.
 */
const DAY = 86_400_000;

interface CalendarEvent { id: string; type: string; title: string; date: string; courseTitle: string | null; link: string | null }
interface Term { id: string; name: string; startDate: string; endDate: string; status: string }
interface Sop { id: string; title: string; audience: string; minutes: number }
interface HelpRow { id: string; status: string; topic: string | null; other: { name?: string | null } | null }

function useMine<T>(path: string, enabled = true) {
  const { user } = useAuth();
  return useQuery({ queryKey: [path, user?.id ?? null, user?.schoolId ?? null], enabled: enabled && !!user?.schoolId, queryFn: () => authedApi<T>(path) });
}

/** The local calendar day, "2026-12-26". */
const dayOf = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

function Section({ id, title, icon: Icon, href, more, children }: { id: string; title: string; icon: ComponentType<{ className?: string }>; href?: string; more?: string; children: ReactNode }) {
  return (
    <section aria-labelledby={`${id}-title`} className="space-y-3" data-testid={id}>
      <div className="flex flex-wrap items-center justify-between gap-x-3">
        <h2 id={`${id}-title`} className="flex items-center gap-2 text-lg font-semibold text-foreground">
          <Icon className="h-5 w-5 shrink-0 text-primary" aria-hidden="true" />
          {title}
        </h2>
        {href && (
          <Link href={href} className="inline-flex min-h-10 items-center gap-1 text-sm font-medium text-primary hover:underline">
            {more} <ChevronRight className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          </Link>
        )}
      </div>
      {children}
    </section>
  );
}

function Loading() {
  return <div className="space-y-2">{[1, 2].map((i) => <Skeleton key={i} className="h-16 w-full rounded-xl" />)}</div>;
}
const Nothing = ({ children }: { children: ReactNode }) => (
  <Card className="border-dashed bg-muted/20"><CardContent className="p-4 text-sm text-muted-foreground">{children}</CardContent></Card>
);
const ROW = "flex min-h-14 items-center gap-3 px-4 py-3 transition-colors hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";

/** A tile with the number waiting. A number that couldn't be read is not shown as 0. */
function Waiting({ href, label, icon: Icon, count, id }: { href: string; label: string; icon: ComponentType<{ className?: string }>; count: number | null | undefined; id: string }) {
  return (
    <Link href={href} className="block rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" data-testid={id}>
      <Card className="h-full transition-colors hover:border-primary/40">
        <CardContent className="flex h-full items-center gap-3 p-4">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary" aria-hidden="true"><Icon className="h-5 w-5" /></span>
          <span className="min-w-0">
            <span className="block break-words text-sm font-semibold text-foreground">{label}</span>
            <span className={count ? "block text-sm font-medium text-primary" : "block text-sm text-muted-foreground"}>
              {count === undefined ? "…" : count === null ? t("common.open") : count > 0 ? t("student.staffHome.unread", { count }) : t("student.staffHome.nothingNew")}
            </span>
          </span>
        </CardContent>
      </Card>
    </Link>
  );
}

function Week() {
  const from = new Date(new Date().toDateString());
  const to = new Date(from.getTime() + 8 * DAY - 1);
  const q = useMine<CalendarEvent[]>(`/calendar?start=${from.toISOString()}&end=${to.toISOString()}`);
  const events = [...(q.data ?? [])].sort((a, b) => Date.parse(a.date) - Date.parse(b.date)).slice(0, 6);
  return (
    <Section id="staff-week" title={t("student.staffHome.week")} icon={CalendarDays} href="/calendar" more={t("nav.calendar")}>
      {q.isLoading ? <Loading /> : q.isError && !q.data ? <LoadFailed onRetry={() => void q.refetch()} /> : events.length === 0 ? <Nothing>{t("student.staffHome.weekEmpty")}</Nothing> : (
        <Card className="overflow-hidden">
          <ul className="divide-y">
            {events.map((e) => {
              const today = new Date(e.date).toDateString() === new Date().toDateString();
              const body = (
                <>
                  <Bell className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
                  <span className="min-w-0 flex-1">
                    <span className="block break-words text-sm font-medium text-foreground">{e.title}</span>
                    <span className="block break-words text-xs text-muted-foreground">
                      {[`${today ? t("common.today") : formatDayShort(e.date)}, ${formatTime(e.date)}`, t(`calendar.types.${e.type}`), e.courseTitle].filter(Boolean).join(" · ")}
                    </span>
                  </span>
                </>
              );
              return <li key={`${e.type}:${e.id}`}>{e.link ? <Link href={e.link} className={ROW}>{body}</Link> : <div className="flex min-h-14 items-center gap-3 px-4 py-3">{body}</div>}</li>;
            })}
          </ul>
        </Card>
      )}
    </Section>
  );
}

function Terms() {
  const q = useMine<Term[]>("/terms");
  const today = dayOf(new Date());
  // The terms running today, then the next one to start.
  const open = (q.data ?? []).filter((x) => x.status !== "archived" && x.endDate.slice(0, 10) >= today).sort((a, b) => a.startDate.localeCompare(b.startDate));
  const now = open.filter((x) => x.startDate.slice(0, 10) <= today);
  const next = open.filter((x) => x.startDate.slice(0, 10) > today).slice(0, 1);
  const rows = [...now.slice(0, 3), ...next];
  return (
    <Section id="staff-terms" title={t("nav.termsScheduling")} icon={CalendarRange} href="/dashboard/admin/terms" more={t("student.staffHome.manageTerms")}>
      {q.isLoading ? <Loading /> : q.isError && !q.data ? <LoadFailed onRetry={() => void q.refetch()} /> : rows.length === 0 ? <Nothing>{t("student.staffHome.noTerm")}</Nothing> : (
        <Card className="overflow-hidden">
          <ul className="divide-y">
            {rows.map((x) => (
              <li key={x.id} className="px-4 py-3">
                <span className="block break-words text-sm font-medium text-foreground">{x.name}</span>
                <span className="block text-xs text-muted-foreground">
                  {now.includes(x) ? t("student.staffHome.termNow", { date: formatDate(x.endDate) }) : t("student.staffHome.termNext", { date: formatDate(x.startDate) })}
                </span>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </Section>
  );
}

function Procedures() {
  const q = useMine<{ sops: Sop[] }>(`/sops?lang=${getLocale()}`);
  // Those written for staff first, then the ones for everybody.
  const sops = [...(q.data?.sops ?? [])].sort((a, b) => Number(b.audience === "staff") - Number(a.audience === "staff")).slice(0, 4);
  return (
    <Section id="staff-sops" title={t("student.staffHome.procedures")} icon={BookOpenCheck} href="/sops" more={t("student.staffHome.allProcedures")}>
      {q.isLoading ? <Loading /> : q.isError && !q.data ? <LoadFailed onRetry={() => void q.refetch()} /> : (
        <Card className="overflow-hidden">
          <ul className="divide-y">
            {sops.map((s) => (
              <li key={s.id}>
                <Link href={`/sops/${s.id}`} className={ROW}>
                  <span className="min-w-0 flex-1 break-words text-sm font-medium text-foreground">{s.title}</span>
                  <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                </Link>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </Section>
  );
}

/** Help they asked for that is still open, or how to ask. (Only admins and teachers give help.) */
function Help() {
  const q = useMine<{ enabled: boolean; sessions: HelpRow[] }>("/help/sessions");
  if (!q.data?.enabled) return null;
  const open = q.data.sessions.filter((s) => s.status === "pending" || s.status === "active");
  return (
    <Section id="staff-help" title={t("nav.helpSessions")} icon={Handshake}>
      <Card>
        <CardContent className="flex flex-wrap items-center justify-between gap-3 p-4">
          <p className="min-w-0 flex-1 basis-48 text-sm text-muted-foreground">
            {open.length > 0 ? t("student.staffHome.helpOpen", { count: open.length }) : t("student.staffHome.helpHint")}
          </p>
          <Button variant="outline" className="h-auto min-h-11 whitespace-normal" asChild>
            <Link href="/help-sessions">{open.length > 0 ? t("student.staffHome.helpSee") : t("student.staffHome.helpAsk")}</Link>
          </Button>
        </CardContent>
      </Card>
    </Section>
  );
}

export function StaffWork() {
  const on = useMyFeatures();
  const messages = useMine<{ count: number }>("/messages/unread-count", on.messages);
  const chats = useMine<{ unreadCount?: number }[]>("/chat/channels", on.chat);
  const chatCount = Array.isArray(chats.data) ? chats.data.reduce((n, c) => n + (c.unreadCount ?? 0), 0) : chats.isError ? null : undefined;
  return (
    <div className="space-y-6 sm:space-y-8" data-testid="staff-work">
      {(on.messages || on.chat) && (
        <div className="grid grid-cols-1 gap-3 min-[360px]:grid-cols-2 sm:gap-4">
          {on.messages && <Waiting id="staff-messages" href="/messages" label={t("nav.messages")} icon={Mail} count={messages.data ? messages.data.count : messages.isError ? null : undefined} />}
          {on.chat && <Waiting id="staff-chat" href="/chat" label={t("nav.chat")} icon={MessageSquare} count={chatCount} />}
        </div>
      )}
      <div className="grid grid-cols-1 gap-6 sm:gap-8 lg:grid-cols-2">
        <div className="min-w-0 space-y-6 sm:space-y-8">
          {on.calendar && <Week />}
          {on.terms && <Terms />}
          <Help />
        </div>
        <div className="min-w-0 space-y-6 sm:space-y-8">
          {on.announcements && <AnnouncementsPanel title={t("student.overview.announcements")} limit={5} />}
          {on.sops && <Procedures />}
        </div>
      </div>
    </div>
  );
}
