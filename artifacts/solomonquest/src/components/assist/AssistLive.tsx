import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation } from "wouter";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, History, Loader2, MapPin } from "lucide-react";
import { toast } from "sonner";
import { t } from "@/i18n";
import { formatDateTime, formatRelative } from "@/i18n/format";
import { apiJson } from "@/components/accounting/shared";
import { initials } from "@/components/activity/activityApi";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { pageLabel } from "@/lib/pageLabel";

/**
 * In School assist, like a shared document: the avatars of the school's
 * admins and staff (and other super admins) who are online, in the banner,
 * and behind them a panel with the page each one is on and the last changes
 * made in the school, also those that didn't go through (API:
 * routes/assist-live.ts).
 */

interface Here { id: string; name: string; avatarUrl: string | null; role: string; page: string | null; seenAt: string; away: boolean }
interface Live { online: Here[]; newestId: number; newChanges: number; ready: boolean }
interface Change {
  id: number; area: string; verb: string; /** Made in their account by this helper (help session). */ helper: string | null; /** Made during "View as" them, by this person. */ viewer?: string | null; by: { id: string; name: string; avatarUrl: string | null } | null; role: string | null; you: boolean;
  item: string | null; on: string | null; count: number | null; fields: string[]; ok: boolean; error: string | null; page: string | null; at: string;
}
type Group = Change & { times: number };

const POLL_MS = 20_000;
const COLORS = ["#1d4ed8", "#be185d", "#047857", "#7c3aed", "#b91c1c", "#0e7490", "#a16207", "#4338ca"];
/** The same colour for the same person, everywhere in the panel. */
function colorOf(id: string): string {
  let h = 0;
  for (const c of id) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return COLORS[h % COLORS.length];
}
const roleName = (role: string | null) => (role === "owner" ? t("superAdmin.assist.live.owner") : role ? t(`common.roles.${role}`) : "");

function Face({ id, name, avatarUrl, away, className = "h-8 w-8" }: { id: string; name: string; avatarUrl: string | null; away?: boolean; className?: string }) {
  return (
    <Avatar className={`${className} border-2 ${away ? "opacity-50" : ""}`} style={{ borderColor: colorOf(id) }}>
      {avatarUrl ? <AvatarImage src={avatarUrl} /> : null}
      <AvatarFallback className="text-[11px] font-semibold text-white" style={{ backgroundColor: colorOf(id) }}>{initials(name)}</AvatarFallback>
    </Avatar>
  );
}

export function AssistLive() {
  const [path] = useLocation();
  const [open, setOpen] = useState(false);
  // The newest change already seen: what came after it counts as new.
  const [seenId, setSeenId] = useState<number | null>(null);
  const { data, refetch } = useQuery({
    queryKey: ["assist-live"],
    queryFn: () => apiJson<Live>(`/api/assist/live?page=${encodeURIComponent(location.pathname)}${seenId !== null ? `&since=${seenId}` : ""}`),
    refetchInterval: POLL_MS,
    refetchOnWindowFocus: true,
    staleTime: 0,
    retry: false,
  });
  const online = useMemo(() => data?.online ?? [], [data]);

  useEffect(() => {
    if (data && seenId === null) setSeenId(data.newestId);
  }, [data, seenId]);
  // Another page: say so at once (others see where this helper is).
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    void refetch();
  }, [path, refetch]);

  // Someone is on the very page being worked on: say it once per visit.
  const told = useRef(new Set<string>());
  useEffect(() => {
    for (const p of online) {
      const key = `${p.id}:${path}`;
      if (p.page === path && !p.away && !told.current.has(key)) {
        told.current.add(key);
        toast.info(t("superAdmin.assist.live.samePageToast", { name: p.name }), { id: `assist-same-${p.id}` });
      }
    }
  }, [online, path]);

  const fresh = data?.newChanges ?? 0;
  const label = `${t("superAdmin.assist.live.here", { count: online.length })}. ${fresh ? t("superAdmin.assist.live.newChanges", { count: fresh }) : t("superAdmin.assist.live.changes")}`;
  const markSeen = useCallback((id: number) => setSeenId((s) => Math.max(s ?? 0, id)), []);

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label={label}
        title={online.map((p) => `${p.name}${pageLabel(p.page) ? ` · ${pageLabel(p.page)}` : ""}`).join("\n") || label}
        data-testid="assist-live"
        className="relative inline-flex min-h-10 shrink-0 items-center gap-1.5 rounded-full bg-amber-50 px-1.5 py-0.5 text-amber-950 hover:bg-white sm:min-h-0"
      >
        {online.length ? (
          <span className="flex -space-x-2" aria-hidden="true">
            {online.slice(0, 3).map((p, i) => (
              <span key={p.id} className={i > 1 ? "max-sm:hidden" : ""} data-testid="assist-face">
                <Face {...p} className="h-7 w-7" />
              </span>
            ))}
          </span>
        ) : null}
        {online.length > 3 ? <span className="hidden text-xs font-semibold sm:inline">+{online.length - 3}</span> : null}
        {online.length > 2 ? <span className="text-xs font-semibold sm:hidden">+{online.length - 2}</span> : null}
        <History className="mx-1 h-4 w-4" aria-hidden="true" />
        {fresh ? (
          <span className="absolute -right-1 -top-1 min-w-4 rounded-full bg-red-700 px-1 text-center text-[10px] font-bold leading-4 text-white" aria-hidden="true" data-testid="assist-new">
            {fresh > 99 ? "99+" : fresh}
          </span>
        ) : null}
      </button>
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent className="z-[10000] flex w-full max-w-full flex-col gap-0 overflow-y-auto p-0 sm:max-w-md" data-testid="assist-panel">
          <SheetHeader className="border-b border-border p-5 pr-14 text-left">
            <SheetTitle>{t("superAdmin.assist.live.title")}</SheetTitle>
            <SheetDescription>{t("superAdmin.assist.live.about")}</SheetDescription>
          </SheetHeader>
          <HereNow online={online} path={path} go={() => setOpen(false)} />
          <Changes newestId={data?.newestId ?? 0} onSeen={markSeen} go={() => setOpen(false)} />
        </SheetContent>
      </Sheet>
    </>
  );
}

function HereNow({ online, path, go }: { online: Here[]; path: string; go: () => void }) {
  return (
    <section className="border-b border-border p-5" aria-labelledby="assist-here">
      <h3 id="assist-here" className="text-sm font-semibold text-foreground">{t("superAdmin.assist.live.here", { count: online.length })}</h3>
      {online.length === 0 ? (
        <p className="mt-2 text-sm text-muted-foreground">{t("superAdmin.assist.live.nobody")}</p>
      ) : (
        <ul className="mt-3 space-y-3">
          {online.map((p) => {
            const same = p.page === path;
            const page = pageLabel(p.page) ?? (p.page ? t("superAdmin.assist.live.otherPage") : null);
            return (
              <li key={p.id} className="flex items-center gap-3" data-testid="assist-person">
                <Face {...p} className="h-9 w-9" />
                <div className="min-w-0 flex-1">
                  <p className="break-words text-sm font-medium text-foreground">
                    {p.name} <span className="font-normal text-muted-foreground">· {roleName(p.role)}</span>
                  </p>
                  <p className={`break-words text-xs ${same ? "font-semibold text-warning" : "text-muted-foreground"}`}>
                    {same ? t("superAdmin.assist.live.samePage") : page ? t("superAdmin.assist.live.onPage", { page }) : null}
                    {p.away ? `${page ? " · " : ""}${t("superAdmin.assist.live.away", { when: formatRelative(p.seenAt) })}` : null}
                    {!page && !p.away ? t("superAdmin.assist.live.online") : null}
                  </p>
                </div>
                {!same && p.page?.startsWith("/dashboard/admin") ? (
                  <Button asChild variant="outline" size="sm" className="shrink-0 max-sm:min-h-10">
                    <Link href={p.page} onClick={go}><MapPin className="mr-1 h-3.5 w-3.5" aria-hidden="true" />{t("superAdmin.assist.live.goThere")}</Link>
                  </Button>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

const sameAs = (a: Change, b: Change) =>
  a.by?.id === b.by?.id && a.helper === b.helper && a.viewer === b.viewer && a.area === b.area && a.verb === b.verb && a.item === b.item && a.on === b.on && a.ok === b.ok && a.error === b.error && a.fields.join() === b.fields.join();

function Changes({ newestId, onSeen, go }: { newestId: number; onSeen: (id: number) => void; go: () => void }) {
  const [failedOnly, setFailedOnly] = useState(false);
  const [person, setPerson] = useState("");
  const [rows, setRows] = useState<Change[]>([]);
  const [people, setPeople] = useState<Map<string, string>>(new Map());
  const [more, setMore] = useState(false);
  const [state, setState] = useState<"loading" | "ok" | "error" | "setup">("loading");
  const asked = useRef(0);

  const load = useCallback(
    async (before?: number) => {
      const mine = ++asked.current;
      try {
        const qs = new URLSearchParams();
        if (before) qs.set("before", String(before));
        if (failedOnly) qs.set("failed", "1");
        if (person) qs.set("userId", person);
        const r = await apiJson<{ changes: Change[]; more: boolean }>(`/api/assist/changes?${qs}`);
        if (mine !== asked.current) return; // a later filter or refresh answered instead
        setRows((old) => (before ? [...old, ...r.changes] : r.changes));
        setMore(r.more);
        setPeople((old) => {
          const next = new Map(old);
          for (const c of r.changes) if (c.by) next.set(c.by.id, c.by.name);
          return next;
        });
        setState("ok");
        if (!before && r.changes[0]) onSeen(r.changes[0].id);
      } catch (err) {
        if (mine !== asked.current) return;
        setState((err as { body?: { code?: string } }).body?.code === "setup_missing" ? "setup" : "error");
      }
    },
    [failedOnly, person, onSeen],
  );
  useEffect(() => {
    void load();
  }, [load, newestId]);

  const groups = useMemo(() => {
    const out: Group[] = [];
    for (const c of rows) {
      const last = out[out.length - 1];
      if (last && sameAs(last, c)) last.times += 1;
      else out.push({ ...c, times: 1 });
    }
    return out;
  }, [rows]);

  return (
    <section className="flex-1 p-5" aria-labelledby="assist-changes">
      <h3 id="assist-changes" className="text-sm font-semibold text-foreground">{t("superAdmin.assist.live.changes")}</h3>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <select
          value={person}
          onChange={(e) => setPerson(e.target.value)}
          aria-label={t("superAdmin.assist.live.everyone")}
          className="h-10 min-w-0 max-w-full flex-1 rounded-md border border-input bg-background px-2 text-sm text-foreground"
          data-testid="assist-person-filter"
        >
          <option value="">{t("superAdmin.assist.live.everyone")}</option>
          {[...people].map(([id, name]) => <option key={id} value={id}>{name}</option>)}
        </select>
        <Button type="button" variant={failedOnly ? "default" : "outline"} aria-pressed={failedOnly} onClick={() => setFailedOnly((v) => !v)} className="h-10 max-w-full whitespace-normal" data-testid="assist-failed-only">
          <AlertTriangle className="mr-1.5 h-4 w-4 shrink-0" aria-hidden="true" />{t("superAdmin.assist.live.failedOnly")}
        </Button>
      </div>
      {state === "loading" ? (
        <div className="flex justify-center py-8"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" aria-hidden="true" /></div>
      ) : state !== "ok" ? (
        <p className="py-6 text-sm text-muted-foreground" data-testid="assist-changes-problem">{t(state === "setup" ? "superAdmin.assist.live.setupMissing" : "superAdmin.assist.live.loadFailed")}</p>
      ) : groups.length === 0 ? (
        <p className="py-6 text-sm text-muted-foreground">{t(failedOnly ? "superAdmin.assist.live.noneFailed" : "superAdmin.assist.live.none")}</p>
      ) : (
        <ol className="mt-4 space-y-4">
          {groups.map((c) => <ChangeRow key={c.id} c={c} />)}
        </ol>
      )}
      {more && state === "ok" ? (
        <Button type="button" variant="outline" className="mt-4 h-10 w-full" onClick={() => void load(rows[rows.length - 1]?.id)} data-testid="assist-older">{t("superAdmin.assist.live.older")}</Button>
      ) : null}
      <p className="mt-5 text-xs text-muted-foreground">
        {t("superAdmin.assist.live.note")}{" "}
        <Link href="/dashboard/admin/audit-log" onClick={go} className="font-medium text-primary underline underline-offset-2">{t("superAdmin.assist.live.auditLink")}</Link>
      </p>
    </section>
  );
}

function ChangeRow({ c }: { c: Group }) {
  const what = [...new Set([c.item, c.on].filter(Boolean))].join(" · ");
  const page = pageLabel(c.page);
  const name = c.you ? t("superAdmin.assist.live.you") : c.by?.name || t("superAdmin.assist.live.someone");
  return (
    <li className="flex gap-3" data-testid="assist-change">
      <Face id={c.by?.id ?? "-"} name={c.by?.name ?? "?"} avatarUrl={c.by?.avatarUrl ?? null} />
      <div className="min-w-0 flex-1 text-sm">
        <p className="break-words text-foreground">
          <span className="font-medium">{name}</span>
          {c.you ? null : <span className="text-muted-foreground"> · {roleName(c.role)}</span>}
        </p>
        {c.helper !== null ? <p className="break-words text-xs text-muted-foreground">{t("helpSessions.log.who", { helper: c.helper, helped: c.by?.name ?? "" })}</p> : null}
        {typeof c.viewer === "string" ? <p className="break-words text-xs text-muted-foreground">{t("layout.impersonation.doneBy", { viewer: c.viewer || "?", name: c.by?.name ?? "" })}</p> : null}
        <p className="break-words text-foreground">
          {t(`superAdmin.assist.areas.${c.area}`)}: {t(`superAdmin.assist.verbs.${c.verb}`)}
          {c.count && c.count > 1 ? ` (${c.count})` : ""}
          {what ? <span className="font-medium"> “{what}”</span> : null}
          {c.times > 1 ? <span className="text-muted-foreground"> ×{c.times}</span> : null}
        </p>
        {c.ok ? null : (
          <p className="mt-1 break-words rounded-md bg-destructive/10 px-2 py-1 text-xs text-destructive" data-testid="assist-change-failed">
            <strong>{t("superAdmin.assist.live.failed")}</strong>{c.error ? ` ${c.error}` : ""}
          </p>
        )}
        {c.fields.length ? (
          <p className="mt-0.5 break-words text-xs text-muted-foreground">{t("superAdmin.assist.live.fields", { fields: c.fields.map((f) => f.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/_/g, " ").toLowerCase()).join(", ") })}</p>
        ) : null}
        <p className="mt-0.5 text-xs text-muted-foreground" title={formatDateTime(c.at)}>
          {formatRelative(c.at)}{page ? ` · ${page}` : ""}
        </p>
      </div>
    </li>
  );
}
