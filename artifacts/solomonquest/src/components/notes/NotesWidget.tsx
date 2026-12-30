import { useMyFeatures } from "@/lib/roleFeatures";
import { LoadFailed } from "@/components/common/States";
import { useCallback, useState } from "react";
import { createPortal } from "react-dom";
import { announceDockPanel, DOCK_PANEL_CLASS, useDockPanelSync, useDockPanelKeyboard } from "@/components/layout/dockEvents";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { toast } from "sonner";
import { StickyNote as StickyNoteIcon, X, Plus, Trash2, Share2, Pin, PinOff, Users } from "lucide-react";
import { useIsMobile } from "@/hooks/use-mobile";
import { useNotes } from "./NotesContext";
import { ShareNoteDialog } from "./ShareNoteDialog";
import { NOTE_COLOR_NAMES, NOTE_COLORS, isDarkNote, type Note } from "./types";
import { t } from "@/i18n";

function NoteCard({ note }: { note: Note }) {
  const { updateNote, deleteNote } = useNotes();
  const isMobile = useIsMobile();
  const { notes_share: mayShare } = useMyFeatures();
  const [shareOpen, setShareOpen] = useState(false);
  const canEdit = note.permission === "owner" || note.permission === "edit";
  const canManage = note.permission === "owner";
  // A light colour tints the card; a dark one is shown as chosen, with white writing.
  const dark = isDarkNote(note.color);

  const handleToggleSticky = () => {
    if (isMobile) {
      toast.info(t("notes.stickyDesktopOnly"));
      return;
    }
    updateNote(note.id, { is_sticky: !note.is_sticky });
  };

  return (
    <div className={`rounded-lg border p-3 space-y-2 ${dark ? "text-white" : ""}`} style={{ background: dark ? note.color : `${note.color}33` }} data-testid="note-card">
      <div className="flex items-center justify-between gap-2">
        <Input
          value={note.title ?? ""}
          onChange={(e) => canEdit && updateNote(note.id, { title: e.target.value })}
          readOnly={!canEdit}
          placeholder={t("notes.untitled")}
          className={`h-7 border-none bg-transparent px-0 text-sm font-medium shadow-none focus-visible:ring-0 ${dark ? "text-white placeholder:text-white/70" : ""}`}
        />
        {note.shared && (
          <Badge variant="outline" className={`text-[10px] capitalize shrink-0 ${dark ? "border-white/50 text-white" : ""}`}>
            {t(`notes.permission.${note.permission}`)}
          </Badge>
        )}
      </div>
      <textarea
        value={note.content}
        onChange={(e) => canEdit && updateNote(note.id, { content: e.target.value })}
        readOnly={!canEdit}
        rows={3}
        placeholder={t("notes.writeSomething")}
        className={`w-full resize-none bg-transparent text-sm outline-none ${dark ? "text-white placeholder:text-white/70" : "placeholder:text-muted-foreground"}`}
      />
      <div className="flex items-end justify-between gap-2 pt-1">
        <div className="grid grid-cols-6" data-testid="note-colors">
          {canManage &&
            NOTE_COLORS.map((c, i) => (
              <button
                key={c}
                type="button"
                aria-label={t(`notes.colors.${NOTE_COLOR_NAMES[i]}`)}
                aria-pressed={note.color === c}
                onClick={() => updateNote(note.id, { color: c })}
                className="flex h-6 w-6 items-center justify-center rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <span className={`h-4 w-4 rounded-full border ${dark ? "border-white/60" : "border-black/20"} ${note.color === c ? (dark ? "ring-2 ring-white" : "ring-2 ring-primary") : ""}`} style={{ background: c }} />
              </button>
            ))}
        </div>
        <div className={`flex items-center gap-0.5 ${dark ? "[&_button]:text-white [&_button:hover]:bg-white/15 [&_span]:text-white" : ""}`}>
          {canManage && (
            <Button variant="ghost" size="icon" className="h-7 w-7" onClick={handleToggleSticky} title={note.is_sticky ? t("notes.unpin") : t("notes.pin")}>
              {note.is_sticky ? <PinOff className="h-3.5 w-3.5" /> : <Pin className="h-3.5 w-3.5" />}
            </Button>
          )}
          {canManage && (
            mayShare && (
              <Button variant="ghost" size="icon" className="h-7 w-7" onClick={() => setShareOpen(true)} title={t("common.share")}>
                <Share2 className="h-3.5 w-3.5" />
                {(note.shareCount ?? 0) > 0 && (
                  <span className="ml-0.5 text-[9px] text-muted-foreground">{note.shareCount}</span>
                )}
              </Button>
            )
          )}
          {canManage && (
            <Button
              variant="ghost"
              size="icon"
              className="h-7 w-7 text-muted-foreground hover:text-destructive"
              onClick={() => deleteNote(note.id)}
              title={t("common.delete")}
            >
              <Trash2 className="h-3.5 w-3.5" />
            </Button>
          )}
        </div>
      </div>
      {canManage && <ShareNoteDialog noteId={note.id} open={shareOpen} onOpenChange={setShareOpen} />}
    </div>
  );
}

/**
 * Notes: a button in the top bar (tablets and computers) or the phone dock
 * (see FloatingDock), and a panel under the top bar / a bottom sheet.
 */
export function NotesWidget({ variant = "header" }: { variant?: "header" | "dock" } = {}) {
  const [open, setOpen] = useState(false);
  const { notes, loading, failed, refresh, createNote } = useNotes();
  const close = useCallback(() => setOpen(false), []);
  const panelId = `notes-${variant}`;
  useDockPanelSync(panelId, close);
  const panel = useDockPanelKeyboard(open, close);

  const toggle = () => {
    if (!open) announceDockPanel(panelId);
    setOpen((o) => !o);
  };

  return (
    <>
      <button
        type="button"
        onClick={toggle}
        aria-expanded={open}
        aria-haspopup="dialog"
        className={`group flex items-center gap-2 rounded-full text-sm font-medium transition-colors ${
          variant === "header" ? "h-9 pl-1 pr-1 lg:pr-3" : "h-10 px-1.5"
        } ${open ? "bg-muted text-foreground" : "text-foreground hover:bg-muted"}`}
        title={t("notes.title")}
        aria-label={t("notes.title")}
        data-testid={`notes-button-${variant}`}
      >
        <span className="flex h-7 w-7 items-center justify-center rounded-full bg-gold text-gold-foreground">
          <StickyNoteIcon className="h-3.5 w-3.5" aria-hidden="true" />
        </span>
        {variant === "header" && <span className="hidden lg:inline">{t("notes.title")}</span>}
      </button>

      {open && createPortal(
        <div
          ref={panel}
          tabIndex={-1}
          role="dialog"
          aria-label={t("notes.title")}
          data-dock-panel="notes"
          className={`${DOCK_PANEL_CLASS[variant]} bg-card shadow-2xl border border-border outline-none flex flex-col overflow-hidden animate-in fade-in ${variant === "header" ? "slide-in-from-top-2" : "slide-in-from-bottom-2"} duration-200 motion-reduce:animate-none`}
        >
          <div className="flex items-center justify-between gap-2 px-4 py-3 border-b border-border shrink-0">
            <div className="flex items-center gap-2.5 min-w-0">
              <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-gold text-gold-foreground">
                <StickyNoteIcon className="h-3.5 w-3.5" aria-hidden="true" />
              </span>
              <span className="font-serif text-xl font-semibold leading-none truncate">{t("notes.title")}</span>
            </div>
            <div className="flex items-center gap-1 shrink-0">
              <Button
                size="sm"
                variant="outline"
                className="h-9 sm:h-8 rounded-full"
                onClick={createNote}
              >
                <Plus className="h-3.5 w-3.5 mr-1" />
                {t("notes.new")}
              </Button>
              <button onClick={close} aria-label={t("notes.close")} className="-mr-1 rounded-full p-2.5 sm:p-2 text-muted-foreground hover:bg-muted hover:text-foreground">
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>

          <div className="flex-1 overflow-y-auto p-3 space-y-3">
            {loading ? (
              <p className="text-sm text-muted-foreground text-center py-8">{t("notes.loading")}</p>
            ) : failed && notes.length === 0 ? (
              <LoadFailed onRetry={() => void refresh()} />
            ) : notes.length === 0 ? (
              <div className="text-center text-sm text-muted-foreground py-12 px-4">
                <StickyNoteIcon className="h-8 w-8 mx-auto mb-2 opacity-30" />
                <p>{t("notes.empty")}</p>
                <p className="mt-2 flex items-center justify-center gap-1 text-xs">
                  <Users className="h-3 w-3" /> {t("notes.shareHint")}
                </p>
              </div>
            ) : (
              notes.map((note) => <NoteCard key={note.id} note={note} />)
            )}
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}
