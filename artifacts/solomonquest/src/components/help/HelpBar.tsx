import { useCallback, useEffect, useRef, useState } from "react";
import { useLocation } from "wouter";
import { Eye, Hand, Hourglass, LogOut, Octagon } from "lucide-react";
import { toast } from "sonner";
import { useAuth } from "@/contexts/AuthContext";
import { apiJson } from "@/lib/apiClient";
import { backToMyself, getHelpState, HELP_NEEDS_EVENT, HELP_PAGE, helpError, ownCall, pictureArrived, setHelpedSession, type HelpNeed, type HelpState } from "@/lib/helpSession";
import { t } from "@/i18n";
import { formatTime } from "@/i18n/format";
import { AskedFor } from "./AskedFor";
import { useHelpedId, useLasting, useWatch } from "./useHelped";

const TONE = { helper: "bg-amber-300 text-amber-950", helped: "bg-destructive text-destructive-foreground" };

/** Fixed to the top with a spacer as tall as itself, so it never covers the page's own header. */
function Bar({ tone, testId, children, below }: { tone: keyof typeof TONE; testId: string; children: React.ReactNode; below?: React.ReactNode }) {
  const bar = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState(44);
  useEffect(() => {
    const el = bar.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setHeight(Math.ceil(el.getBoundingClientRect().height)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return (
    <>
      <div className="fixed inset-x-0 top-0 z-[9999]">
        <div ref={bar} role="status" data-testid={testId} className={`flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 px-4 py-2 text-sm font-medium shadow-md sm:justify-center ${TONE[tone]}`}>{children}</div>
        {below ? <div className="mx-auto max-w-md p-2">{below}</div> : null}
      </div>
      <div style={{ height }} aria-hidden="true" />
    </>
  );
}
const BTN = "inline-flex shrink-0 items-center gap-1 rounded-md px-2.5 py-1 text-xs font-semibold transition-colors disabled:opacity-60 max-sm:min-h-10";

// ─── In the helper's tab ─────────────────────────────────────────────────────

interface Screen { status: string; expiresAt?: string; watching?: boolean; picture?: boolean; grants: { area: string; status: string }[] }

function HelperBar({ help }: { help: HelpState }) {
  const [state, setState] = useState<Screen | null>(null);
  const [need, setNeed] = useState<HelpNeed | null>(null);
  const [leaving, setLeaving] = useState(false);
  const [lost, setLost] = useState(false);
  const [tooLarge, setTooLarge] = useState(false);
  const [path] = useLocation();
  const needRef = useRef<HelpNeed | null>(null);
  needRef.current = need;

  useEffect(() => {
    // What the last page needed says nothing about this one.
    setNeed(null);
  }, [path]);
  useEffect(() => {
    const on = (e: Event) => setNeed((e as CustomEvent<HelpNeed>).detail);
    window.addEventListener(HELP_NEEDS_EVENT, on);
    return () => window.removeEventListener(HELP_NEEDS_EVENT, on);
  }, []);

  // One tab per session: a copy of this tab (duplicated, or opened by a link)
  // would send a second picture over the first. The copy steps aside.
  useEffect(() => {
    if (typeof BroadcastChannel === "undefined") return;
    const ch = new BroadcastChannel(`sq-help-${help.id}`);
    const me = Math.random();
    ch.onmessage = (e: MessageEvent<{ ask?: number; taken?: number }>) => {
      if (e.data.ask && e.data.ask !== me) ch.postMessage({ taken: e.data.ask });
      else if (e.data.taken === me) backToMyself();
    };
    ch.postMessage({ ask: me });
    return () => ch.close();
  }, [help.id]);

  // The picture of this tab, about once a second, and the answer: goes on, waits, or is over.
  useEffect(() => {
    let over = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let share: import("./screenShare").Share | null = null;
    let known = new Map<string, string>();
    let first = true;
    let fails = 0;
    const tick = async () => {
      let wait = 700;
      try {
        const parcel = share ? await share.take() : null;
        const s = await ownCall<Screen>(`/api/help/sessions/${help.id}/screen`, parcel ?? {});
        if (over) return;
        if (fails) share?.restart(); // what was sent meanwhile is lost: start from a whole page
        fails = 0;
        setLost(false);
        setTooLarge(!!parcel?.tooLarge);
        if (s.status !== "active") {
          backToMyself();
          return;
        }
        for (const g of s.grants) {
          const was = known.get(g.area);
          if (first || was === g.status) continue;
          const area = t(`helpSessions.areas.${g.area}.name`);
          if (g.status === "allowed") {
            const n = needRef.current;
            if (n?.area === g.area) setNeed(null);
            if (n?.area === g.area && n.read) window.location.reload();
            else toast.success(t(g.area === "delete" ? "helpSessions.helper.allowedOnce" : "helpSessions.helper.allowed", { area }));
          } else if (g.status === "refused") toast.info(t("helpSessions.helper.refused", { area }));
        }
        known = new Map(s.grants.map((g) => [g.area, g.status]));
        first = false;
        setState(s);
        if (s.picture) pictureArrived();
      } catch (err) {
        if (over) return;
        if ((err as { status?: number }).status === 404) return backToMyself();
        fails++;
        setLost(fails > 2);
        wait = Math.min(10_000, 700 * 2 ** fails);
      }
      timer = setTimeout(() => void tick(), wait);
    };
    void import("./screenShare")
      .then((m) => { if (!over) share = m.shareScreen(); })
      .finally(() => { if (!over) void tick(); });
    return () => {
      over = true;
      clearTimeout(timer);
      share?.stop();
    };
  }, [help.id]);

  const noPicture = useLasting(state?.picture === false) || tooLarge;
  const paused = lost || state?.watching === false || noPicture;
  const waiting = !!need && state?.grants.some((g) => g.area === need.area && g.status === "asked");
  const ask = async () => {
    if (!need) return;
    try {
      await ownCall(`/api/help/sessions/${help.id}/ask`, { area: need.area });
      setState((s) => (s ? { ...s, grants: [...s.grants.filter((g) => g.area !== need.area), { area: need.area, status: "asked" }] } : s));
    } catch (err) {
      toast.error((err as Error).message);
    }
  };

  return (
    <Bar tone="helper" testId="helper-bar">
      <span className="min-w-0 flex-1 basis-40 sm:flex-none sm:basis-auto">
        {paused ? <><Hourglass size={14} className="mr-1 inline" aria-hidden="true" />{t(lost ? "helpSessions.helper.lost" : state?.watching === false ? "helpSessions.helper.paused" : tooLarge ? "helpSessions.helper.tooLarge" : "helpSessions.helper.noPicture", { name: help.name })}</> : t("helpSessions.helper.bar", { name: help.name })}
        {state?.expiresAt ? <span className="ml-1 hidden opacity-80 sm:inline">· {t("helpSessions.until", { time: formatTime(state.expiresAt) })}</span> : null}
      </span>
      <button
        type="button"
        data-testid="helper-leave"
        disabled={leaving}
        onClick={async () => {
          setLeaving(true);
          await ownCall(`/api/help/sessions/${help.id}/stop`).catch(() => undefined);
          backToMyself();
        }}
        className={`${BTN} bg-amber-950 text-amber-50 hover:bg-amber-900`}
      >
        <LogOut size={14} aria-hidden="true" /> {t("helpSessions.helper.leave")}
      </button>
      {need ? (
        <span className="flex w-full flex-wrap items-center justify-between gap-2 border-t border-amber-950/20 pt-1.5 sm:justify-center" data-testid="helper-needs">
          <span className="min-w-0 flex-1 sm:flex-none">{t(waiting ? "helpSessions.helper.asking" : "helpSessions.helper.needs", { name: help.name, area: t(`helpSessions.areas.${need.area}.name`) })}</span>
          {!waiting && <button type="button" data-testid="helper-ask" onClick={() => void ask()} className={`${BTN} bg-amber-950 text-amber-50 hover:bg-amber-900`}><Hand size={14} aria-hidden="true" /> {t("helpSessions.helper.ask")}</button>}
        </span>
      ) : null}
    </Bar>
  );
}

// ─── On the screens of the person being helped ───────────────────────────────

export async function stopHelp(id: string): Promise<void> {
  try {
    await apiJson(`/api/help/sessions/${id}/stop`, { method: "POST", json: {} });
    setHelpedSession(null);
  } catch (err) {
    toast.error(helpError(((err as { body?: { code?: string } }).body)?.code) ?? t("helpSessions.stopFailed"));
  }
}

function HelpedBar({ id }: { id: string }) {
  const [path, navigate] = useLocation();
  const onPage = path === HELP_PAGE;
  // The Help sessions page follows the session itself, with the picture.
  const { watch, refresh } = useWatch(onPage ? null : id, false);
  const [name, setName] = useState("");
  const [stopping, setStopping] = useState(false);
  const active = watch?.status === "active";
  const noPicture = useLasting(active && watch?.picture === false);
  useEffect(() => {
    if (!active || name) return;
    void apiJson<{ sessions: { id: string; other: { name: string } | null }[] }>("/api/help/sessions").then((r) => setName(r.sessions.find((s) => s.id === id)?.other?.name ?? "")).catch(() => undefined);
  }, [active, id, name]);
  if (onPage || !active || !watch) return null;
  return (
    <Bar tone="helped" testId="helped-bar" below={<AskedFor id={id} name={name} grants={watch.grants} onAnswered={refresh} />}>
      <span className="min-w-0 flex-1 basis-40 sm:flex-none sm:basis-auto">{t(noPicture ? "helpSessions.helped.noPicture" : "helpSessions.helped.bar", { name })}</span>
      <span className="flex gap-2">
        <button type="button" data-testid="helped-watch" onClick={() => navigate(HELP_PAGE)} className={`${BTN} bg-black/20 hover:bg-black/30`}><Eye size={14} aria-hidden="true" /> {t("helpSessions.helped.watch")}</button>
        <button type="button" data-testid="helped-stop" disabled={stopping} onClick={async () => { setStopping(true); await stopHelp(id); setStopping(false); }} className={`${BTN} bg-white text-destructive hover:bg-white/90`}><Octagon size={14} aria-hidden="true" /> {t("helpSessions.stop")}</button>
      </span>
    </Bar>
  );
}

export function HelpBar() {
  const { session } = useAuth();
  const [help] = useState(() => getHelpState());
  const helped = useHelpedId();
  const signedIn = !!session;
  const bar = useCallback(() => (help ? <HelperBar help={help} /> : signedIn && helped ? <HelpedBar id={helped} /> : null), [help, helped, signedIn]);
  return bar();
}
