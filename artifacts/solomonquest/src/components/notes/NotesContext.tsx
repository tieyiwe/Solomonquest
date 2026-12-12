import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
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
  refresh: () => Promise<void>;
  createNote: () => Promise<Note | null>;
  updateNote: (id: string, patch: Partial<Note>) => Promise<void>;
  deleteNote: (id: string) => Promise<void>;
}

const NotesContext = createContext<NotesContextValue | null>(null);

export function NotesProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const [notes, setNotes] = useState<Note[]>([]);
  const [loading, setLoading] = useState(true);
  const notesRef = useRef<Note[]>([]);
  notesRef.current = notes;

  const refresh = useCallback(async () => {
    if (!user) return;
    setLoading(true);
    try {
      const res = await authedFetch("/api/notes");
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        setNotes(data.notes ?? []);
      } else {
        console.error("[notes] Failed to load notes:", data?.error);
      }
    } catch (err) {
      console.error("[notes] Failed to load notes:", err);
    } finally {
      setLoading(false);
    }
    // Keyed on the id, not the profile object: a profile refetch (e.g. after
    // an avatar change) must not reload every note.
  }, [user?.id]);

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

  const updateNote = useCallback(async (id: string, patch: Partial<Note>) => {
    // Optimistic update
    setNotes((prev) => prev.map((n) => (n.id === id ? { ...n, ...patch } : n)));
    const res = await authedFetch(`/api/notes/${id}`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    });
    if (res.ok) {
      const data = await res.json();
      setNotes((prev) => prev.map((n) => (n.id === id ? { ...n, ...data } : n)));
    }
  }, []);

  const deleteNote = useCallback(async (id: string) => {
    setNotes((prev) => prev.filter((n) => n.id !== id));
    await authedFetch(`/api/notes/${id}`, { method: "DELETE" });
  }, []);

  return (
    <NotesContext.Provider value={{ notes, loading, refresh, createNote, updateNote, deleteNote }}>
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
