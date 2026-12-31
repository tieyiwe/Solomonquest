import { isHelping } from "@/lib/helpSession";
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { useMyFeatures } from "@/lib/roleFeatures";
import { supabase } from "@/lib/supabase";
import { useAuth } from "@/contexts/AuthContext";
import { toast } from "sonner";
import type { Note } from "./types";
import { freeSpot } from "./placement";
import { t } from "@/i18n";

async function authedFetch(path: string, init?: RequestInit) {
  const { data: { session } } = await supabase.auth.getSession();
  return fetch(path, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${session?.access_token}`,
      ...(init?.headers ?? {}),
    },
  });
}

interface NotesContextValue {
  notes: Note[];
  loading: boolean;
  /** The last read failed: "no notes yet" would be a lie. */
  failed: boolean;
  refresh: () => Promise<void>;
  createNote: () => Promise<Note | null>;
  updateNote: (id: string, patch: Partial<Note>) => Promise<void>;
  deleteNote: (id: string) => Promise<void>;
}

const NotesContext = createContext<NotesContextValue | null>(null);

export function NotesProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  // Role Permissions: notes switched off for this role (the API refuses them).
  const { notes: notesOn } = useMyFeatures();
  const [notes, setNotes] = useState<Note[]>([]);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const notesRef = useRef<Note[]>([]);
  notesRef.current = notes;
  const loadedFor = useRef<string | null>(null);

  const refresh = useCallback(async () => {
    if (!user) return;
    // Notes belong to a school: an account without one (super admin,
    // platform supervisor) has none, and asking only got a 400.
    if (!user.schoolId || !notesOn || isHelping()) {
      setNotes([]);
      setLoading(false);
      return;
    }
    // Another school (or account): its notes never show while this one's load.
    if (loadedFor.current !== `${user.id}:${user.schoolId}`) {
      loadedFor.current = `${user.id}:${user.schoolId}`;
      setNotes([]);
    }
    setLoading(true);
    setFailed(false);
    // What the person changes while the list is being read is newer than the list.
    const meanwhile = new Map<string, Partial<Note>>(sendingRef.current);
    readsRef.current.add(meanwhile);
    try {
      const res = await authedFetch("/api/notes");
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        const fresh: Note[] = data.notes ?? [];
        setNotes(fresh.map((n) => {
          const unsaved = { ...meanwhile.get(n.id), ...pendingRef.current.get(n.id) };
          return { ...n, ...unsaved };
        }));
      } else if (data?.code === "feature_off") {
        // Switched off for this role (the answer can arrive before the switches do).
        setNotes([]);
      } else {
        setFailed(true);
        console.error("[notes] Failed to load notes:", data?.error);
      }
    } catch (err) {
      setFailed(true);
      console.error("[notes] Failed to load notes:", err);
    } finally {
      readsRef.current.delete(meanwhile);
      setLoading(false);
    }
    // Keyed on the id and school, not the profile object: a profile refetch
    // (e.g. after an avatar change) must not reload every note.
  }, [user?.id, user?.schoolId, notesOn]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  const createNote = useCallback(async (): Promise<Note | null> => {
    try {
      // Start new notes in a free spot inside the content area (the DB
      // default of 80,80 lands on the sidebar menu).
      const pos = freeSpot(
        notesRef.current.filter((n) => n.is_sticky).map((n) => ({ x: n.pos_x, y: n.pos_y, w: n.width, h: n.height })),
      );
      const res = await authedFetch("/api/notes", {
        method: "POST",
        body: JSON.stringify({ title: "", content: "", pos_x: pos.x, pos_y: pos.y }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data?.error ?? t("notes.createFailedStatus", { status: res.status }));
        return null;
      }
      let note = data as Note;
      if (note && note.id && (note.pos_x !== pos.x || note.pos_y !== pos.y)) {
        // An API that ignores the position on create: set it right after.
        note = { ...note, pos_x: pos.x, pos_y: pos.y };
        authedFetch(`/api/notes/${note.id}`, { method: "PATCH", body: JSON.stringify({ pos_x: pos.x, pos_y: pos.y }) }).catch(() => {});
      }
      setNotes((prev) => [note, ...prev]);
      return note;
    } catch {
      toast.error(t("notes.createFailed"));
      return null;
    }
  }, []);

  // Saving: the screen updates on every keystroke, but the network save is
  // debounced per note (text) and a server reply never overwrites fields the
  // person has edited since. Before, each keystroke sent a PATCH and each
  // reply replaced the text with what it was when that request left — late
  // or out-of-order replies made letters vanish and the cursor jump.
  const pendingRef = useRef(new Map<string, Partial<Note>>());
  const timersRef = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  // One save per note at a time: a second one waits for the first one's answer.
  // Sent side by side, the first answer still said "not pinned" and took a note
  // pinned meanwhile off the screen, and an older colour could be stored last.
  const sendingRef = useRef(new Map<string, Partial<Note>>());
  const readsRef = useRef(new Set<Map<string, Partial<Note>>>());
  const failedToastRef = useRef(0);

  const flush = useCallback(async (id: string, leaving = false) => {
    const timer = timersRef.current.get(id);
    if (timer) clearTimeout(timer);
    timersRef.current.delete(id);
    const patch = pendingRef.current.get(id);
    if (!patch || Object.keys(patch).length === 0) return;
    // Its turn comes when the answer does; a page being left can't wait.
    if (sendingRef.current.has(id) && !leaving) return;
    pendingRef.current.delete(id);
    sendingRef.current.set(id, { ...sendingRef.current.get(id), ...patch });
    let more = false;
    try {
      const body = JSON.stringify(patch);
      const res = await authedFetch(`/api/notes/${id}`, {
        method: "PATCH",
        body,
        // A browser refuses a request that outlives the page when it carries
        // more than 64 KB: a long note (100,000 characters are allowed) was
        // never saved at all.
        keepalive: new Blob([body]).size < 60_000,
      });
      if (!res.ok) throw new Error(String(res.status));
      const data = (await res.json().catch(() => ({}))) as Partial<Note>;
      // Only take server fields the person hasn't touched (sent or since).
      const newer = { ...sendingRef.current.get(id), ...pendingRef.current.get(id) };
      const fromServer: Partial<Note> = {};
      for (const [k, v] of Object.entries(data)) {
        if (k in patch || k in newer) continue;
        (fromServer as Record<string, unknown>)[k] = v;
      }
      if (Object.keys(fromServer).length) setNotes((prev) => prev.map((n) => (n.id === id ? { ...n, ...fromServer } : n)));
      more = pendingRef.current.has(id);
    } catch {
      more = pendingRef.current.has(id);
      // Keep the edit queued so the next change (or leaving the page) retries it.
      pendingRef.current.set(id, { ...patch, ...(pendingRef.current.get(id) ?? {}) });
      if (Date.now() - failedToastRef.current > 10_000) {
        failedToastRef.current = Date.now();
        toast.error(t("notes.saveFailed"));
      }
    } finally {
      sendingRef.current.delete(id);
    }
    // Changed while this was on its way (text still being typed has its own timer).
    if (more && !timersRef.current.has(id)) await flush(id);
  }, []);

  const updateNote = useCallback(
    async (id: string, patch: Partial<Note>) => {
      setNotes((prev) => prev.map((n) => (n.id === id ? { ...n, ...patch } : n)));
      pendingRef.current.set(id, { ...(pendingRef.current.get(id) ?? {}), ...patch });
      for (const read of readsRef.current) read.set(id, { ...read.get(id), ...patch });
      const textOnly = Object.keys(patch).every((k) => k === "content" || k === "title");
      const existing = timersRef.current.get(id);
      if (existing) clearTimeout(existing);
      if (textOnly) {
        timersRef.current.set(id, setTimeout(() => void flush(id), 600));
        return;
      }
      await flush(id);
    },
    [flush],
  );

  // Save anything still waiting when the tab is hidden or closed.
  useEffect(() => {
    const flushAll = () => {
      for (const id of Array.from(pendingRef.current.keys())) void flush(id, true);
    };
    const onVisibility = () => {
      if (document.visibilityState === "hidden") flushAll();
    };
    window.addEventListener("pagehide", flushAll);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("pagehide", flushAll);
      document.removeEventListener("visibilitychange", onVisibility);
      flushAll();
    };
  }, [flush]);

  const deleteNote = useCallback(async (id: string) => {
    const timer = timersRef.current.get(id);
    if (timer) clearTimeout(timer);
    timersRef.current.delete(id);
    pendingRef.current.delete(id);
    const removed = notesRef.current.find((n) => n.id === id);
    setNotes((prev) => prev.filter((n) => n.id !== id));
    try {
      const res = await authedFetch(`/api/notes/${id}`, { method: "DELETE" });
      if (!res.ok && res.status !== 404) throw new Error(String(res.status));
    } catch {
      // Not deleted: bring it back (it used to vanish until the next load).
      if (removed) setNotes((prev) => (prev.some((n) => n.id === id) ? prev : [removed, ...prev]));
      toast.error(t("notes.deleteFailed"));
    }
  }, []);

  return (
    <NotesContext.Provider value={{ notes, loading, failed, refresh, createNote, updateNote, deleteNote }}>
      {children}
    </NotesContext.Provider>
  );
}

export function useNotes() {
  const ctx = useContext(NotesContext);
  if (!ctx) throw new Error("useNotes must be used within a NotesProvider");
  return ctx;
}

export { authedFetch as notesAuthedFetch };
