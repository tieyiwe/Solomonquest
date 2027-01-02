import { LoadFailed } from "@/components/common/States";
import { useEffect, useState } from "react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Loader2, X, Search } from "lucide-react";
import { toast } from "sonner";
import { okJson } from "@/lib/okJson";
import { notesAuthedFetch } from "./NotesContext";
import { t } from "@/i18n";
import { roleLabel } from "@/lib/roleHome";

interface ShareEntry {
  id: string;
  userId: string;
  permission: "view" | "edit";
  firstName: string | null;
  lastName: string | null;
  email: string | null;
}

interface SearchUser {
  id: string;
  first_name: string;
  last_name: string;
  internal_email: string;
  role: string;
}

export function ShareNoteDialog({
  noteId,
  open,
  onOpenChange,
}: {
  noteId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [shares, setShares] = useState<ShareEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchFailed, setSearchFailed] = useState(false);
  const [query, setQuery] = useState("");
  // "Not shared with anyone" is never said when the list couldn't be read.
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [results, setResults] = useState<SearchUser[]>([]);
  const [searching, setSearching] = useState(false);

  useEffect(() => {
    if (!open) return;
    setLoading(true);
    setFailed(false);
    notesAuthedFetch(`/api/notes/${noteId}/shares`)
      .then((r) => { if (!r.ok) throw new Error(String(r.status)); return r.json(); })
      .then((data) => setShares(data.shares ?? []))
      .catch(() => setFailed(true))
      .finally(() => setLoading(false));
  }, [open, noteId, attempt]);

  useEffect(() => {
    if (!query.trim()) {
      setResults([]);
      return;
    }
    let wanted = true; // an answer for words since changed is dropped
    const t = setTimeout(() => {
      setSearching(true);
      setSearchFailed(false);
      notesAuthedFetch(`/api/users/search?query=${encodeURIComponent(query.trim())}`)
        .then(okJson)
        .then((data) => wanted && setResults(Array.isArray(data) ? data : []))
        .catch(() => { if (wanted) { setResults([]); setSearchFailed(true); } })
        .finally(() => wanted && setSearching(false));
    }, 300);
    return () => {
      wanted = false;
      clearTimeout(t);
      setSearching(false);
    };
  }, [query]);

  const alreadyShared = new Set(shares.map((s) => s.userId));

  const handleShare = async (userId: string) => {
    try {
      const res = await notesAuthedFetch(`/api/notes/${noteId}/share`, {
        method: "POST",
        body: JSON.stringify({ user_id: userId, permission: "view" }),
      });
      if (!res.ok) throw new Error(t("notes.shareFailed"));
      const target = results.find((r) => r.id === userId);
      if (target) {
        setShares((prev) => [
          ...prev,
          {
            id: crypto.randomUUID(),
            userId,
            permission: "view",
            firstName: target.first_name,
            lastName: target.last_name,
            email: target.internal_email,
          },
        ]);
      }
      setQuery("");
      setResults([]);
      toast.success(t("notes.shared"));
    } catch {
      toast.error(t("notes.shareFailed"));
    }
  };

  const handleUnshare = async (userId: string) => {
    const before = shares;
    setShares((prev) => prev.filter((s) => s.userId !== userId));
    try {
      const res = await notesAuthedFetch(`/api/notes/${noteId}/share/${userId}`, { method: "DELETE" });
      if (!res.ok && res.status !== 404) throw new Error(String(res.status));
    } catch {
      // Still shared: show it again instead of pretending it stopped.
      setShares(before);
      toast.error(t("notes.unshareFailed"));
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("notes.shareTitle")}</DialogTitle>
        </DialogHeader>

        <div className="space-y-1.5">
          <div className="relative">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
            <Input
              className="pl-9"
              placeholder={t("notes.searchPeople")}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
          {searching && <p className="text-xs text-muted-foreground">{t("notes.searching")}</p>}
          {searchFailed && !searching && query.trim() && <p role="alert" className="text-xs text-destructive">{t("common.loadFailed")}</p>}
          {results.length > 0 && (
            <div className="border rounded-md divide-y max-h-40 overflow-y-auto">
              {results
                .filter((r) => !alreadyShared.has(r.id))
                .map((r) => (
                  <button
                    key={r.id}
                    onClick={() => handleShare(r.id)}
                    className="w-full text-left px-3 py-2 text-sm hover:bg-muted/50 flex items-center justify-between"
                  >
                    <span>
                      {r.first_name} {r.last_name}{" "}
                      <span className="text-muted-foreground">({roleLabel(r.role)})</span>
                    </span>
                    <span className="text-xs text-primary">{t("common.share")}</span>
                  </button>
                ))}
            </div>
          )}
        </div>

        <div className="space-y-2 pt-2">
          <p className="text-xs font-medium text-muted-foreground uppercase tracking-wide">
            {t("notes.sharedWith")}
          </p>
          {loading ? (
            <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
          ) : failed ? (
            <LoadFailed onRetry={() => setAttempt((n) => n + 1)} />
          ) : shares.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t("notes.notShared")}</p>
          ) : (
            <div className="space-y-1.5">
              {shares.map((s) => (
                <div key={s.userId} className="flex items-center justify-between text-sm">
                  <span>
                    {s.firstName} {s.lastName}
                    <Badge variant="outline" className="ml-2 text-[11px] capitalize">
                      {t(`notes.permission.${s.permission}`)}
                    </Badge>
                  </span>
                  <button
                    onClick={() => handleUnshare(s.userId)}
                    className="text-muted-foreground hover:text-destructive"
                    aria-label={t("notes.unshare")}
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
