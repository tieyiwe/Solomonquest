import { useEffect, useRef, useState } from "react";
import { useLocation, useSearch } from "wouter";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Loader2 } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { followActiveSchool, switchActiveSchool, useMySchools, type MySchoolsResponse } from "@/lib/memberships";
import { getExpectedSchool, SCHOOL_CHANGED_EVENT, SCHOOL_SWITCHING_EVENT } from "@/lib/activeSchool";
import { formsKeptIn } from "@/lib/formKeeper";
import { apiJson } from "@/lib/apiClient";
import { dashboardPathForRole, roleLabel } from "@/lib/roleHome";
import { t } from "@/i18n";

/**
 * When the account's active school changed somewhere else (another tab of
 * this browser, or the phone), this tab starts over in it: nothing of the
 * previous school stays on screen or in memory, and nothing this tab sends
 * acts in a school it isn't showing (lib/activeSchool.ts).
 */
export function SchoolChangeWatcher(): null {
  const queryClient = useQueryClient();
  const [, setLocation] = useLocation();
  const { user } = useAuth();
  const busy = useRef(false);
  const userRef = useRef(user);
  userRef.current = user;
  const { data: mine } = useMySchools();
  const mineRef = useRef(mine);
  mineRef.current = mine;

  useEffect(() => {
    const onChanged = async (e: Event) => {
      if (busy.current || !userRef.current) return;
      busy.current = true;
      const from = getExpectedSchool();
      const fromName = mineRef.current?.schools.find((s) => s.schoolId === from?.schoolId)?.name;
      try {
        const now = await followActiveSchool(queryClient, setLocation);
        // "Failed to load …" of the page that was left: it was refused because of the change, which is
        // what is said below. (Not when something was being saved: that it wasn't has to be seen.)
        if (!(e as CustomEvent<{ saving?: boolean }>).detail?.saving) for (const x of toast.getToasts()) if ("type" in x && x.type === "error") toast.dismiss(x.id);
        const kept = !!from?.schoolId && formsKeptIn(from.userId, from.schoolId, from.role).some((f) => Date.now() - f.at < 60_000);
        const name = await apiJson<{ name?: string }>("/api/schools/my").then((s) => s?.name ?? "").catch(() => "");
        const sameSchool = !!from?.schoolId && now.schoolId === from.schoolId;
        // Taken away by the school, not changed by themselves.
        const theirs = await apiJson<MySchoolsResponse>("/api/me/schools").catch(() => null);
        const there = theirs?.schools.find((s) => s.schoolId === from?.schoolId);
        if (theirs && from?.schoolId && !there && fromName && name) {
          toast.info(t("schools.switcher.noLonger", { from: fromName, school: name }), { duration: 12000 });
          return;
        }
        if (sameSchool && there?.roles && from?.role && !(there.roles as string[]).includes(from.role)) {
          toast.info(t("roles.switch.taken", { was: roleLabel(from.role), role: roleLabel(now.role) }), { duration: 12000 });
          return;
        }
        toast.info(sameSchool ? t("roles.switch.followed", { role: roleLabel(now.role) }) : name ? t("schools.switcher.followed", { school: name }) : t("schools.switcher.followedNoName"), {
          duration: kept ? 12000 : 6000,
          description: kept ? (sameSchool && from?.role ? t("roles.switch.keptForm", { role: roleLabel(from.role) }) : fromName ? t("schools.keptForm.left", { school: fromName }) : t("schools.keptForm.leftNoName")) : undefined,
        });
      } catch {
        window.location.reload();
      } finally {
        busy.current = false;
      }
    };
    window.addEventListener(SCHOOL_CHANGED_EVENT, onChanged);
    return () => window.removeEventListener(SCHOOL_CHANGED_EVENT, onChanged);
  }, [queryClient, setLocation]);
  return null;
}

/** Full-screen cover while the app moves to another school, so no page shows one school's name over another's data. */
export function SchoolSwitchCover() {
  const [state, setState] = useState<{ on: boolean; name: string; profile?: string }>({ on: false, name: "" });
  useEffect(() => {
    const on = (e: Event) => {
      const { schoolName: name, profile } = (e as CustomEvent<{ schoolName: string | null; profile?: string }>).detail ?? {};
      setState(name === null || name === undefined ? { on: false, name: "" } : { on: true, name, profile });
    };
    window.addEventListener(SCHOOL_SWITCHING_EVENT, on);
    return () => window.removeEventListener(SCHOOL_SWITCHING_EVENT, on);
  }, []);
  if (!state.on) return null;
  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="school-switch-cover"
      className="fixed inset-0 z-[100] flex flex-col items-center justify-center gap-3 bg-background/95 backdrop-blur-sm"
    >
      <Loader2 className="h-7 w-7 animate-spin text-primary" aria-hidden="true" />
      <p className="px-6 text-center text-base font-medium text-foreground">
        {state.profile ? t("roles.switch.switchingTo", { role: roleLabel(state.profile) }) : state.name ? t("schools.switcher.switchingTo", { school: state.name }) : t("schools.switcher.switching")}
      </p>
    </div>
  );
}

/**
 * Links in notifications and e-mails carry the school they are about
 * (`?school=<id>`, api-server lib/notificationSchool.ts). Opening one while
 * working in another of your schools switches to that school first, then
 * shows the page; the parameter is dropped from the address either way.
 * Someone who isn't a member of that school just gets the page.
 */
export function SchoolFromLink(): null {
  const search = useSearch();
  const [location, setLocation] = useLocation();
  const { user } = useAuth();
  const { data: mine } = useMySchools();
  const queryClient = useQueryClient();
  const busy = useRef(false);
  const wanted = new URLSearchParams(search).get("school");

  useEffect(() => {
    if (!wanted || busy.current || !user) return;
    const params = new URLSearchParams(window.location.search);
    params.delete("school");
    const q = params.toString();
    const strip = () => {
      window.history.replaceState(window.history.state, "", `${window.location.pathname}${q ? `?${q}` : ""}${window.location.hash}`);
    };
    if (wanted === user.schoolId) return strip();
    if (!mine) return; // wait for the list of schools
    const target = mine.schools.find((s) => s.schoolId === wanted && !s.suspended);
    strip();
    if (!target) return;
    busy.current = true;
    // The rest of the link (e.g. ?review=<application>) is kept for the page there.
    switchActiveSchool(target.schoolId, queryClient, setLocation, `${location}${q ? `?${q}` : ""}`, target.name)
      .then(() => toast.success(t("schools.switcher.switched", { school: target.name })))
      .catch((e) => toast.error((e as Error).message || t("schools.switcher.failed")))
      .finally(() => {
        busy.current = false;
      });
  }, [wanted, user, mine, queryClient, setLocation, location]);
  return null;
}

const UUID_IN_PATH = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

/**
 * A page whose address names something of another of the person's schools
 * (the back button after a switch, an old tab or bookmark, a link sent
 * before): the page itself shows nothing of it (the API answers "not found"
 * outside its school), and this offers the switch: "This page belongs to
 * Alpha. You're working in Beta. [Switch to Alpha]". Only asked for people in
 * several schools, once per object (GET /me/schools/locate).
 */
export function OtherSchoolNotice(): null {
  const [location, setLocation] = useLocation();
  const { user } = useAuth();
  const { data: mine } = useMySchools();
  const queryClient = useQueryClient();
  // The page the address names. Someone whose role differs between their
  // schools (admin here, teacher there) is sent to their home here before the
  // answer comes back: the page they asked for is remembered across that one
  // redirect, so they still get the offer instead of an unexplained home page.
  const asked = useRef<{ id: string; path: string; at: number; keptOn: string | null } | null>(null);
  const idInPath = location.match(UUID_IN_PATH)?.[0] ?? null;
  if (idInPath) asked.current = { id: idInPath, path: location, at: Date.now(), keptOn: null };
  else if (asked.current && asked.current.keptOn !== location) {
    // Kept on the home the redirect led to, and only there: the next move forgets it.
    const redirected = asked.current.keptOn === null && location === dashboardPathForRole(user?.role) && Date.now() - asked.current.at < 4000;
    if (redirected) asked.current.keptOn = location;
    else asked.current = null;
  }
  const id = asked.current?.id ?? null;
  const askedPath = asked.current?.path ?? location;
  const several = (mine?.schools.length ?? 0) > 1;
  const current = mine?.schools.find((s) => s.active);
  const { data: owner } = useQuery({
    queryKey: ["me", "schools", "locate", id, user?.schoolId ?? ""],
    queryFn: () => apiJson<{ schoolId: string; name: string }>(`/api/me/schools/locate?id=${encodeURIComponent(id!)}`).catch(() => null),
    enabled: !!id && several && !!user?.schoolId,
    staleTime: 5 * 60_000,
    retry: false,
  });

  useEffect(() => {
    if (!owner || !id || owner.schoolId === user?.schoolId) return;
    const target = mine?.schools.find((s) => s.schoolId === owner.schoolId);
    if (!target) return;
    const path = askedPath;
    toast(t("schools.switcher.belongsTo", { school: target.name, current: current?.name ?? "" }), {
      id: "other-school",
      duration: 15000,
      action: {
        label: t("schools.switcher.switchHere", { school: target.name }),
        onClick: () => {
          switchActiveSchool(target.schoolId, queryClient, setLocation, path, target.name)
            .then(() => toast.success(t("schools.switcher.switched", { school: target.name })))
            .catch((e) => toast.error((e as Error).message || t("schools.switcher.failed")));
        },
      },
    });
    return () => {
      toast.dismiss("other-school");
    };
  }, [owner, id, user?.schoolId]); // eslint-disable-line react-hooks/exhaustive-deps
  return null;
}
