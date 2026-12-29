import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useIsSchoolOwner } from "@/components/ownership/shared";
import { latestFeatures } from "@/lib/roleFeatures";
import { useLocation } from "wouter";
import { useQuery } from "@tanstack/react-query";
import { Command as CommandPrimitive } from "cmdk";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import {
  Search, UserRound, BookOpen, FileText, Loader2, ChevronRight, ClipboardList, Layers, Inbox, Megaphone,
  LifeBuoy, BookOpenCheck, Clock, Zap, Sparkles,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { RememberOpener, useReturnFocus } from "@/hooks/use-return-focus";
import { LoadFailed } from "@/components/common/States";
import { useAuth } from "@/contexts/AuthContext";
import { supabase } from "@/lib/supabase";
import { apiJson } from "@/lib/apiClient";
import { getLocale, t } from "@/i18n";
import { formatDate } from "@/i18n/format";
import { fold, popularEntries, searchNav, type NavEntry } from "@/lib/navIndex";
import { useNavIndex } from "@/components/search/useNavIndex";
import { useKeyboardSafeDialogStyle } from "@/hooks/use-keyboard-safe-dialog";
import { cn } from "@/lib/utils";

interface UserResult { type: "user"; id: string; title: string; subtitle: string; role: string }
interface CourseResult { type: "course"; id: string; title: string; subtitle: string }
interface SubmissionResult { type: "submission"; id: string; title: string; subtitle: string; assignmentId: string; courseId: string | null }
interface WorkResult { type: "assignment" | "quiz"; id: string; title: string; courseId: string; courseTitle: string; dueDate: string | null; opensAt: string | null }
interface ProgramResult { type: "program"; id: string; title: string; subtitle: string }
interface ApplicationResult { type: "application"; id: string; title: string; status: string; programName: string | null }
interface AnnouncementResult { type: "announcement"; id: string; title: string; courseId: string | null }

interface SearchResponse {
  users: UserResult[];
  courses: CourseResult[];
  submissions: SubmissionResult[];
  assignments?: WorkResult[];
  quizzes?: WorkResult[];
  programs?: ProgramResult[];
  applications?: ApplicationResult[];
  announcements?: AnnouncementResult[];
}

const EMPTY_RESULTS: SearchResponse = { users: [], courses: [], submissions: [] };
/** Records come from the server; pages/actions/help are matched instantly in the browser. */
const SERVER_DEBOUNCE_MS = 250;

async function runSearch(q: string): Promise<SearchResponse> {
  const {
    data: { session },
  } = await supabase.auth.getSession();
  const res = await fetch(`/api/search?q=${encodeURIComponent(q)}`, {
    headers: { Authorization: `Bearer ${session?.access_token ?? ""}` },
  });
  if (!res.ok) throw new Error(`search ${res.status}`);
  return res.json();
}

// Where a result navigates to depends on the viewer's own role — pages
// that would view a result are gated per-role by the router (see
// Router.tsx), so a link that's valid for an admin isn't necessarily one
// a teacher or student can open. Results with no page for the viewer
// render without a link rather than pointing somewhere that 403s.
const isAdmin = (role?: string | null) => role === "admin" || role === "super_admin";
function courseHref(role: string | undefined | null, courseId: string, tab?: string): string {
  if (isAdmin(role)) return "/dashboard/admin/courses";
  const q = tab ? `?tab=${tab}` : "";
  if (role === "teacher") return `/dashboard/teacher/courses/${courseId}${q}`;
  return `/dashboard/student/courses/${courseId}${q}`;
}
function userHref(role: string | undefined | null): string | null {
  return isAdmin(role) ? "/dashboard/admin/users" : null;
}
function submissionHref(role: string | undefined | null): string | null {
  if (role === "teacher") return "/dashboard/teacher/gradebook";
  if (role === "student") return "/dashboard/student/assignments";
  return null;
}
function workHref(role: string | undefined | null, w: WorkResult): string {
  if (w.type === "quiz") {
    if (role === "teacher") return `/dashboard/teacher/quiz-builder?courseId=${encodeURIComponent(w.courseId)}&quizId=${encodeURIComponent(w.id)}`;
    if ((role === "student" || role === "staff") && !w.opensAt) return `/dashboard/student/quizzes/${w.id}`;
    return courseHref(role, w.courseId, "quizzes");
  }
  if (role === "student" || role === "staff") return w.opensAt ? courseHref(role, w.courseId, "assignments") : "/dashboard/student/assignments";
  return courseHref(role, w.courseId, "assignments");
}
function homeFor(role: string | undefined | null): string {
  if (isAdmin(role)) return "/dashboard/admin";
  if (role === "teacher") return "/dashboard/teacher";
  if (role === "parent") return "/dashboard/parent";
  return "/dashboard/student";
}

type HelpHit = { id: string; title: string; subtitle?: string; href: string; kind: "guide" | "sop" };
type GuidesModule = typeof import("@/help/guides");

/** Help Center guides (loaded the first time search opens) and SOP titles for staff. */
function useHelpHits(open: boolean, role: string | null | undefined, query: string): HelpHit[] {
  const [guides, setGuides] = useState<GuidesModule | null>(null);
  const isOwner = useIsSchoolOwner();
  useEffect(() => {
    if (!open || guides) return;
    let alive = true;
    import("@/help/guides").then((m) => alive && setGuides(m)).catch(() => {});
    return () => {
      alive = false;
    };
  }, [open, guides]);
  const staff = role === "admin" || role === "super_admin" || role === "teacher" || role === "staff";
  const lang = getLocale();
  const { data: sops } = useQuery({
    queryKey: ["sops", lang],
    queryFn: () => apiJson<{ locale: string; sops: { id: string; title: string; summary: string; category: string }[] }>(`/api/sops?lang=${lang}`),
    enabled: open && staff && latestFeatures().sops,
    staleTime: 10 * 60_000,
  });
  return useMemo(() => {
    const q = query.trim();
    if (q.length < 2) return [];
    const out: HelpHit[] = [];
    const words = fold(q).split(/\s+/).filter(Boolean);
    for (const s of sops?.sops ?? []) {
      const hay = fold(`${s.title} ${s.summary} ${s.category}`);
      if (words.every((w) => hay.includes(w))) out.push({ id: `sop-${s.id}`, title: s.title, subtitle: t("search.sopLabel"), href: `/sops/${s.id}`, kind: "sop" });
      if (out.length >= 4) break;
    }
    if (guides && role) {
      const audience = (role === "super_admin" ? "super_admin" : role) as Parameters<GuidesModule["guidesFor"]>[0];
      const pool = guides.guidesFor(audience, undefined, isOwner);
      for (const g of guides.searchGuides(pool, q).slice(0, 4)) {
        out.push({ id: `guide-${g.slug}`, title: g.title, subtitle: t("search.guideLabel"), href: `/help/${g.slug}`, kind: "guide" });
      }
    }
    return out;
  }, [query, sops, guides, role, isOwner]);
}

/** Phone: full screen (native search); tablet/computer: the centered palette. */
const PALETTE_CLASS =
  "sq-palette fixed z-50 flex flex-col overflow-hidden bg-background shadow-lg outline-none " +
  "inset-0 pt-[env(safe-area-inset-top,0px)] " +
  "md:inset-auto md:left-1/2 md:top-[12vh] md:w-full md:max-w-xl md:-translate-x-1/2 md:rounded-xl md:border md:pt-0 md:max-h-[72vh] " +
  "data-[state=open]:animate-in data-[state=open]:fade-in-0 md:data-[state=open]:zoom-in-95 motion-reduce:animate-none";

export function GlobalSearch() {
  const { opener, onCloseAutoFocus } = useReturnFocus();
  const { user } = useAuth();
  const role = user?.role;
  const [, navigate] = useLocation();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<SearchResponse>(EMPTY_RESULTS);
  const [isLoading, setIsLoading] = useState(false);
  // The records couldn't be searched: never "No results", as if the student or the course weren't there.
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const requestIdRef = useRef(0);
  const { entries } = useNavIndex();
  const help = useHelpHits(open, role, query);
  const keyboardStyle = useKeyboardSafeDialogStyle();

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setOpen((o) => !o);
      }
    };
    const openFromElsewhere = (e: Event) => {
      const q = (e as CustomEvent<{ query?: string }>).detail?.query;
      if (q) setQuery(q);
      setOpen(true);
    };
    document.addEventListener("keydown", handler);
    window.addEventListener(OPEN_SEARCH_EVENT, openFromElsewhere);
    return () => {
      document.removeEventListener("keydown", handler);
      window.removeEventListener(OPEN_SEARCH_EVENT, openFromElsewhere);
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    const trimmed = query.trim();
    if (debounceRef.current) clearTimeout(debounceRef.current);
    const thisRequestId = ++requestIdRef.current;
    setFailed(false);

    if (trimmed.length < 2) {
      setResults(EMPTY_RESULTS);
      setIsLoading(false);
      return;
    }

    setIsLoading(true);
    debounceRef.current = setTimeout(() => {
      runSearch(trimmed)
        .then((data) => {
          if (requestIdRef.current === thisRequestId) setResults(data);
        })
        .catch(() => {
          if (requestIdRef.current !== thisRequestId) return;
          setResults(EMPTY_RESULTS);
          setFailed(true);
        })
        .finally(() => {
          if (requestIdRef.current === thisRequestId) setIsLoading(false);
        });
    }, SERVER_DEBOUNCE_MS);

    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
  }, [query, open, attempt]);

  const closeAndReset = useCallback(() => {
    setOpen(false);
    setQuery("");
    setResults(EMPTY_RESULTS);
  }, []);

  const go = useCallback(
    (href: string | null) => {
      if (!href) return;
      closeAndReset();
      const samePath = href.split(/[?#]/)[0] === window.location.pathname;
      navigate(href);
      // Same page, new #section: wouter doesn't fire hashchange.
      if (samePath && href.includes("#")) window.dispatchEvent(new HashChangeEvent("hashchange"));
    },
    [closeAndReset, navigate],
  );

  const trimmedQuery = query.trim();
  const navHits = useMemo(() => (trimmedQuery ? searchNav(entries, trimmedQuery, 14) : []), [entries, trimmedQuery]);
  const pageHits = navHits.filter((e) => e.kind === "page").slice(0, 8);
  const suggested = useMemo(() => (trimmedQuery ? [] : popularEntries(entries, role)), [entries, role, trimmedQuery]);
  // Student: open assignments matching the word become "Hand in …" actions.
  const handIn: NavEntry[] =
    role === "student" || role === "staff"
      ? (results.assignments ?? [])
          .filter((a) => !a.opensAt)
          .slice(0, 3)
          .map((a) => ({
            id: `hand-in-${a.id}`, kind: "action", title: t("search.actions.handInItem", { title: a.title }), titleEn: "", path: [a.courseTitle],
            href: "/dashboard/student/assignments", icon: FileText, keywords: "",
          }))
      : [];
  const actionHits = [...navHits.filter((e) => e.kind === "action"), ...handIn].slice(0, 6);
  const work = [...(results.assignments ?? []), ...(results.quizzes ?? [])];
  const hasRecords =
    results.users.length + results.courses.length + results.submissions.length + work.length +
      (results.programs?.length ?? 0) + (results.applications?.length ?? 0) + (results.announcements?.length ?? 0) > 0;
  const nothing = !!trimmedQuery && !pageHits.length && !actionHits.length && !hasRecords && !help.length && !isLoading && !failed;

  const entryItem = (e: NavEntry, group: string) => {
    const Icon = e.icon;
    return (
      <CommandPrimitive.Item
        key={`${group}-${e.id}-${e.href}`}
        value={`${group}-${e.id}-${e.href}`}
        onSelect={() => go(e.href)}
        className={ITEM}
        data-testid={`search-${group}-item`}
      >
        <span className={cn(ICON_TILE, e.kind === "action" && "bg-gold/15 text-gold-foreground dark:text-gold")} aria-hidden="true">
          <Icon />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate font-medium">{e.title}</span>
          {e.path.length > 0 && <span className="block truncate text-xs text-muted-foreground">{e.path.join(" › ")}</span>}
        </span>
        <ChevronRight className="!size-4 text-muted-foreground/50 md:hidden" aria-hidden="true" />
      </CommandPrimitive.Item>
    );
  };
  const recordItem = (key: string, title: string, subtitle: string | null | undefined, Icon: typeof Search, href: string | null) => (
    <CommandPrimitive.Item key={key} value={key} disabled={!href} onSelect={() => go(href)} className={ITEM} data-testid="search-record-item">
      <span className={ICON_TILE} aria-hidden="true">
        <Icon />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate">{title}</span>
        {subtitle && <span className="block truncate text-xs text-muted-foreground">{subtitle}</span>}
      </span>
    </CommandPrimitive.Item>
  );

  return (
    <>
      <Button
        variant="ghost"
        size="icon"
        className="rounded-full shrink-0"
        onClick={() => setOpen(true)}
        aria-label={t("search.open")}
        data-testid="search-open"
      >
        <Search className="h-5 w-5 text-muted-foreground" />
      </Button>

      <DialogPrimitive.Root open={open} onOpenChange={(o) => (o ? setOpen(true) : closeAndReset())}>
        <DialogPrimitive.Portal>
          <DialogPrimitive.Overlay className="fixed inset-0 z-50 hidden md:block bg-black/60 data-[state=open]:animate-in data-[state=open]:fade-in-0" />
          <DialogPrimitive.Content
            className={PALETTE_CLASS}
            style={keyboardStyle ? { bottom: keyboardStyle.bottom } : undefined}
            aria-describedby={undefined}
            data-testid="search-palette"
            onCloseAutoFocus={onCloseAutoFocus}
          >
            <RememberOpener opener={opener} />
            <DialogPrimitive.Title className="sr-only">{t("search.open")}</DialogPrimitive.Title>
            <CommandPrimitive shouldFilter={false} loop className="flex min-h-0 flex-1 flex-col">
              <div className="flex items-center gap-2 border-b px-3 md:px-4" cmdk-input-wrapper="">
                <Search className="h-5 w-5 shrink-0 text-muted-foreground" aria-hidden="true" />
                <CommandPrimitive.Input
                  value={query}
                  onValueChange={setQuery}
                  placeholder={t("search.placeholder")}
                  enterKeyHint="go"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  data-testid="search-input"
                  className="h-14 flex-1 min-w-0 bg-transparent text-base outline-none placeholder:text-muted-foreground md:h-12 md:text-sm"
                />
                {isLoading && <Loader2 className="h-4 w-4 shrink-0 animate-spin text-muted-foreground" aria-label={t("search.searching")} />}
                <DialogPrimitive.Close className="shrink-0 rounded-md px-2 py-2 text-[15px] font-medium text-primary md:hidden" data-testid="search-cancel">
                  {t("common.cancel")}
                </DialogPrimitive.Close>
              </div>
              <CommandPrimitive.List className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 pb-[max(0.75rem,env(safe-area-inset-bottom))] md:max-h-[calc(72vh-3rem)]">
                {!trimmedQuery && suggested.length > 0 && (
                  <CommandPrimitive.Group heading={t("search.suggested")} className={GROUP}>
                    {suggested.map((e) => entryItem(e, "suggested"))}
                  </CommandPrimitive.Group>
                )}
                {pageHits.length > 0 && (
                  <CommandPrimitive.Group heading={t("search.pagesGroup")} className={GROUP} data-testid="search-group-pages">
                    {pageHits.map((e) => entryItem(e, "pages"))}
                  </CommandPrimitive.Group>
                )}
                {actionHits.length > 0 && (
                  <CommandPrimitive.Group heading={t("search.actionsGroup")} className={GROUP} data-testid="search-group-actions">
                    {actionHits.map((e) => entryItem(e, "actions"))}
                  </CommandPrimitive.Group>
                )}
                {hasRecords && (
                  <CommandPrimitive.Group heading={t("search.recordsGroup")} className={GROUP} data-testid="search-group-records">
                    {results.users.map((r) => recordItem(`user-${r.id}`, r.title, r.subtitle, UserRound, userHref(role)))}
                    {results.courses.map((r) => recordItem(`course-${r.id}`, r.title, r.subtitle, BookOpen, courseHref(role, r.id)))}
                    {work.map((w) =>
                      recordItem(
                        `${w.type}-${w.id}`,
                        w.title,
                        [w.type === "quiz" ? t("search.quiz") : t("search.assignment"), w.courseTitle, w.opensAt ? t("search.opensOn", { date: formatDate(w.opensAt) }) : w.dueDate ? t("search.dueOn", { date: formatDate(w.dueDate) }) : null]
                          .filter(Boolean)
                          .join(" · "),
                        w.opensAt ? Clock : w.type === "quiz" ? ClipboardList : FileText,
                        workHref(role, w),
                      ),
                    )}
                    {(results.programs ?? []).map((r) => recordItem(`program-${r.id}`, r.title, [t("search.program"), r.subtitle].filter(Boolean).join(" · "), Layers, "/dashboard/admin/programs"))}
                    {(results.applications ?? []).map((r) => recordItem(`application-${r.id}`, r.title, [t("search.application"), r.programName].filter(Boolean).join(" · "), Inbox, "/dashboard/admin/admissions"))}
                    {(results.announcements ?? []).map((r) =>
                      recordItem(`announcement-${r.id}`, r.title, t("search.announcement"), Megaphone, r.courseId && !isAdmin(role) && role !== "parent" ? courseHref(role, r.courseId) : homeFor(role)),
                    )}
                    {results.submissions.map((r) => recordItem(`submission-${r.id}`, r.title, r.subtitle, FileText, submissionHref(role)))}
                  </CommandPrimitive.Group>
                )}
                {help.length > 0 && (
                  <CommandPrimitive.Group heading={t("search.helpGroup")} className={GROUP} data-testid="search-group-help">
                    {help.map((h) => recordItem(h.id, h.title, h.subtitle, h.kind === "sop" ? BookOpenCheck : LifeBuoy, h.href))}
                  </CommandPrimitive.Group>
                )}
                {trimmedQuery.length === 1 && !pageHits.length && !actionHits.length && (
                  <p className="py-6 text-center text-sm text-muted-foreground">{t("search.minChars")}</p>
                )}
                {failed && trimmedQuery.length > 1 && <LoadFailed className="mx-1 my-3" onRetry={() => setAttempt((n) => n + 1)} />}
                {nothing && trimmedQuery.length > 1 && (
                  <div className="flex flex-col items-center gap-2 py-10 text-center text-sm text-muted-foreground">
                    <Sparkles className="h-5 w-5" aria-hidden="true" />
                    {t("search.noResults", { query: trimmedQuery })}
                  </div>
                )}
                {!trimmedQuery && (
                  <p className="flex items-center justify-center gap-1.5 px-3 py-4 text-xs text-muted-foreground">
                    <Zap className="h-3.5 w-3.5" aria-hidden="true" />
                    {t("search.hint")}
                  </p>
                )}
              </CommandPrimitive.List>
            </CommandPrimitive>
          </DialogPrimitive.Content>
        </DialogPrimitive.Portal>
      </DialogPrimitive.Root>
    </>
  );
}

/** Opens the search palette from anywhere (e.g. the More sheet). */
export const OPEN_SEARCH_EVENT = "sq-open-search";

const GROUP =
  "py-1 [&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:pt-3 [&_[cmdk-group-heading]]:pb-1.5 [&_[cmdk-group-heading]]:text-[11px] [&_[cmdk-group-heading]]:font-semibold [&_[cmdk-group-heading]]:uppercase [&_[cmdk-group-heading]]:tracking-[0.12em] [&_[cmdk-group-heading]]:text-muted-foreground";
const ITEM =
  "flex min-h-12 cursor-pointer select-none items-center gap-3 rounded-lg px-2 py-1.5 text-sm outline-none data-[selected=true]:bg-accent data-[selected=true]:text-accent-foreground data-[disabled=true]:cursor-default data-[disabled=true]:opacity-60 [&_svg]:size-4 [&_svg]:shrink-0";
const ICON_TILE = "flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary";
