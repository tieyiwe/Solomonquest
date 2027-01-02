import { memo, useEffect, useRef, useState } from "react";
import {
  AlertCircle,
  Ban,
  Check,
  CheckCheck,
  Copy,
  Loader2,
  Reply,
  Pencil,
  RotateCcw,
  SmilePlus,
  Trash2,
} from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { ChatAvatar } from "./ChatAvatar";
import { RichText } from "./RichText";
import { languageName, useAutoTranslate, useMessageTranslation } from "./translation";
import { AttachmentView } from "./Attachment";
import { EmojiPopover, QUICK_REACTIONS } from "./EmojiPicker";
import { apiFetch } from "./chatApi";
import { EDIT_WINDOW_MS, fullTimestamp, timeLabel } from "./format";
import type { ChatMessage, Reaction, RepliedTo } from "./types";
import { t } from "@/i18n";

export interface MessageHandlers {
  /** Not there when the school lets this person read only. */
  onReact?: (messageId: string, emoji: string) => void;
  /** Answers this message: the reply shows it above its own words. */
  onReply?: (msg: ChatMessage) => void;
  onStartEdit?: (msg: ChatMessage) => void;
  onRetry: (messageId: string) => void;
  onDiscard: (messageId: string) => void;
  onCopy: (msg: ChatMessage) => void;
  /** Phones: long-press opens the action sheet. */
  onOpenActions?: (msg: ChatMessage) => void;
  /** Asks to delete (the page confirms first). */
  onDelete?: (msg: ChatMessage) => void;
  /** Whether the current user may delete this message. */
  canDelete?: (msg: ChatMessage) => boolean;
}

export function canEditMessage(msg: ChatMessage, currentUserId: string): boolean {
  return (
    msg.sender?.id === currentUserId &&
    !msg.deleted &&
    !msg.attachmentUrl &&
    !msg._optimistic &&
    Date.now() - new Date(msg.created_at).getTime() < EDIT_WINDOW_MS
  );
}

// ---------------------------------------------------------------------------
// Edited marker — opens the edit history
// ---------------------------------------------------------------------------

export function EditHistoryList({ messageId }: { messageId: string }) {
  const [history, setHistory] = useState<{ content: string; editedAt: string | null }[] | null>(null);
  useEffect(() => {
    let alive = true;
    apiFetch(`/api/chat/messages/${messageId}/edits`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => alive && setHistory(data?.history ?? []))
      .catch(() => alive && setHistory([]));
    return () => {
      alive = false;
    };
  }, [messageId]);
  if (history === null) return <p className="text-xs text-muted-foreground">{t("common.loading")}</p>;
  if (history.length === 0) return <p className="text-xs text-muted-foreground">{t("chat.row.noHistory")}</p>;
  return (
    <ol className="space-y-2">
      {history.map((h, i) => (
        <li key={i} className="text-sm border-b last:border-0 pb-2 last:pb-0">
          <p className="text-[11px] text-muted-foreground mb-0.5">
            {h.editedAt ? t("chat.row.before", { time: fullTimestamp(h.editedAt) }) : t("chat.row.currentVersion")}
          </p>
          <p className="whitespace-pre-wrap break-words">{h.content}</p>
        </li>
      ))}
    </ol>
  );
}

function EditedMarker({ messageId, own }: { messageId: string; own?: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          onClick={(e) => e.stopPropagation()}
          className={`text-[11px] underline decoration-dotted underline-offset-2 ${
            own ? "text-primary-foreground/75 hover:text-primary-foreground" : "text-muted-foreground hover:text-foreground"
          }`}
          aria-label={t("chat.row.editedAria")}
        >
          {t("chat.row.edited")}
        </button>
      </PopoverTrigger>
      <PopoverContent aria-label={t("chat.actions.editHistory")} align="start" className="w-72 max-h-72 overflow-y-auto">
        <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-2">{t("chat.actions.editHistory")}</p>
        {open && <EditHistoryList messageId={messageId} />}
      </PopoverContent>
    </Popover>
  );
}

// ---------------------------------------------------------------------------
// Reactions
// ---------------------------------------------------------------------------

function ReactionChips({
  reactions,
  currentUserId,
  onToggle,
  showAdd,
  align,
}: {
  reactions: Reaction[];
  currentUserId: string;
  onToggle?: (emoji: string) => void;
  showAdd: boolean;
  align: "start" | "end";
}) {
  if (reactions.length === 0) return null;
  return (
    <div className={`flex items-center gap-1 flex-wrap mt-1 ${align === "end" ? "justify-end" : ""}`}>
      {reactions.map((r) => {
        const mine = r.userIds.includes(currentUserId);
        return (
          <button
            key={r.emoji}
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onToggle?.(r.emoji);
            }}
            disabled={!onToggle}
            aria-pressed={mine}
            aria-label={mine ? t("chat.row.reactionsMine", { emoji: r.emoji, count: r.count }) : t("chat.row.reactions", { emoji: r.emoji, count: r.count })}
            className={`h-8 md:h-6 text-xs rounded-full px-2 border flex items-center gap-1 transition-colors ${
              mine
                ? "bg-gold/15 border-gold/60 text-foreground"
                : "bg-card border-border hover:bg-muted text-foreground"
            }`}
          >
            <span aria-hidden="true">{r.emoji}</span>
            <span className="text-[11px] font-medium tabular-nums">{r.count}</span>
          </button>
        );
      })}
      {showAdd && onToggle && (
        <EmojiPopover
          side="top"
          align="start"
          onPick={onToggle}
          trigger={
            <button
              type="button"
              onClick={(e) => e.stopPropagation()}
              className="h-8 md:h-6 w-8 md:w-7 rounded-full border border-dashed text-muted-foreground hover:text-foreground hover:bg-muted flex items-center justify-center"
              aria-label={t("chat.row.addReaction")}
            >
              <SmilePlus className="w-3.5 h-3.5" />
            </button>
          }
        />
      )}
    </div>
  );
}

/** What a reply answers, above its own words. Tapping it goes to that message. */
export function Quote({ quote, currentUserId, own = false, onOpen }: { quote: RepliedTo; currentUserId: string; own?: boolean; onOpen?: () => void }) {
  const text = quote.gone ? t("chat.row.quoteGone") : quote.attachmentName || quote.content;
  const who = quote.gone ? null : quote.senderId === currentUserId ? t("chat.row.you") : quote.senderName || t("common.unknown");
  const inner = (
    <>
      {who && <span className="block truncate text-xs font-semibold">{who}</span>}
      <span className={`line-clamp-2 break-words text-xs [overflow-wrap:anywhere] ${quote.gone ? "italic" : ""}`}>{text}</span>
    </>
  );
  const cls = `block w-full min-w-0 max-w-full rounded-md border-l-4 border-gold px-2 py-1 text-left ${own ? "bg-primary-foreground/15 text-primary-foreground" : "bg-muted text-foreground"}`;
  if (quote.gone || !onOpen) return <div className={cls} data-testid="chat-quote">{inner}</div>;
  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        onOpen();
      }}
      className={`${cls} hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring`}
      aria-label={t("chat.row.quoteLabel", { who: who ?? "", text })}
      data-testid="chat-quote"
    >
      {inner}
    </button>
  );
}

function FailedNotice({ msg, onRetry, onDiscard, align }: { msg: ChatMessage; onRetry: () => void; onDiscard: () => void; align: "start" | "end" }) {
  return (
    <div className={`flex items-center gap-1 mt-1 text-xs text-destructive ${align === "end" ? "justify-end" : ""}`} role="alert">
      <AlertCircle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
      <span className="truncate">{msg._failed || t("chat.row.notSent")}</span>
      <button type="button" onClick={onRetry} className="inline-flex items-center gap-1 min-h-8 py-1 px-2 rounded-md font-semibold hover:bg-destructive/10">
        <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" /> {t("chat.row.retry")}
      </button>
      <button type="button" onClick={onDiscard} className="inline-flex items-center gap-1 min-h-8 py-1 px-2 rounded-md hover:bg-destructive/10" aria-label={t("chat.row.discard")}>
        <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
      </button>
    </div>
  );
}

function Receipt({ seen, className = "" }: { seen: boolean; className?: string }) {
  return (
    <span title={seen ? t("chat.row.seen") : t("chat.row.sent")} className={`inline-flex shrink-0 ${className}`}>
      {seen ? <CheckCheck className="w-3.5 h-3.5" aria-label={t("chat.row.seen")} /> : <Check className="w-3.5 h-3.5" aria-label={t("chat.row.sent")} />}
    </span>
  );
}

// ---------------------------------------------------------------------------
// Desktop hover toolbar
// ---------------------------------------------------------------------------

function HoverToolbar({
  msg,
  canEdit,
  handlers,
}: {
  msg: ChatMessage;
  canEdit: boolean;
  handlers: MessageHandlers;
}) {
  const react = handlers.onReact;
  const btn =
    "h-8 w-8 inline-flex items-center justify-center rounded-md text-muted-foreground hover:text-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";
  return (
    <div
      className="absolute right-4 -top-4 z-10 hidden md:flex items-center gap-0.5 rounded-lg border bg-popover text-popover-foreground shadow-sm p-0.5 opacity-0 pointer-events-none group-hover:opacity-100 group-hover:pointer-events-auto group-focus-within:opacity-100 group-focus-within:pointer-events-auto transition-opacity motion-reduce:transition-none"
      role="toolbar"
      aria-label={t("chat.row.messageActions")}
    >
      {react && (
        <>
          {QUICK_REACTIONS.slice(0, 3).map((e) => (
            <button key={e} type="button" className={`${btn} text-base`} onClick={() => react(msg.id, e)} aria-label={t("chat.actions.reactWith", { emoji: e })} title={t("chat.actions.reactWith", { emoji: e })}>
              {e}
            </button>
          ))}
          <EmojiPopover
            side="top"
            align="end"
            onPick={(e) => react(msg.id, e)}
            trigger={
              <button type="button" className={btn} aria-label={t("chat.row.addReaction")} title={t("chat.row.addReaction")}>
                <SmilePlus className="w-4 h-4" />
              </button>
            }
          />
        </>
      )}
      {handlers.onReply && (
        <button type="button" className={btn} onClick={() => handlers.onReply!(msg)} aria-label={t("chat.actions.reply")} title={t("chat.actions.reply")}>
          <Reply className="w-4 h-4" />
        </button>
      )}
      {canEdit && handlers.onStartEdit && (
        <button type="button" className={btn} onClick={() => handlers.onStartEdit!(msg)} aria-label={t("chat.row.editMessage")} title={t("chat.row.editWithin")}>
          <Pencil className="w-4 h-4" />
        </button>
      )}
      {!msg.attachmentUrl && (
        <button type="button" className={btn} onClick={() => handlers.onCopy(msg)} aria-label={t("chat.actions.copyText")} title={t("chat.actions.copyText")}>
          <Copy className="w-4 h-4" />
        </button>
      )}
      {handlers.onDelete && handlers.canDelete?.(msg) && (
        <button
          type="button"
          className={`${btn} hover:text-destructive`}
          onClick={() => handlers.onDelete!(msg)}
          aria-label={t("chat.row.deleteMessage")}
          title={t("chat.row.deleteMessage")}
        >
          <Trash2 className="w-4 h-4" />
        </button>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Long-press (phones)
// ---------------------------------------------------------------------------

function useLongPress(onLongPress: (() => void) | undefined, ms = 450) {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const start = useRef<{ x: number; y: number } | null>(null);
  const fired = useRef(false);
  const firedAt = useRef(0);
  const clear = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  };
  if (!onLongPress) return { fired, props: {} };
  return {
    fired,
    props: {
      onTouchStart: (e: React.TouchEvent) => {
        fired.current = false;
        const touch = e.touches[0];
        start.current = { x: touch.clientX, y: touch.clientY };
        clear();
        timer.current = setTimeout(() => {
          fired.current = true;
          firedAt.current = Date.now();
          if (navigator.vibrate) navigator.vibrate(10);
          onLongPress();
        }, ms);
      },
      onTouchMove: (e: React.TouchEvent) => {
        const touch = e.touches[0];
        if (start.current && (Math.abs(touch.clientX - start.current.x) > 8 || Math.abs(touch.clientY - start.current.y) > 8)) clear();
      },
      onTouchEnd: clear,
      onTouchCancel: clear,
      onContextMenu: (e: React.MouseEvent) => {
        // Long-press on touch also fires contextmenu; use it as the trigger
        // and suppress the native callout.
        e.preventDefault();
        clear();
        // Skip if the long-press timer already opened the sheet for this press.
        if (fired.current && Date.now() - firedAt.current < 800) return;
        fired.current = true;
        firedAt.current = Date.now();
        onLongPress();
      },
    },
  };
}

// ---------------------------------------------------------------------------
// Row
// ---------------------------------------------------------------------------

export interface MessageRowProps {
  msg: ChatMessage;
  currentUserId: string;
  /** Bubble layout (phones) instead of the compact list layout (desktop). */
  bubbles: boolean;
  /** First message of a run from the same sender. */
  groupStart: boolean;
  /** Last message of a run from the same sender. */
  groupEnd: boolean;
  /** Show sender names on bubbles (group conversations). */
  showNames: boolean;
  /** DM read receipt state for own messages; undefined = don't show. */
  seen?: boolean;
  handlers: MessageHandlers;
  /** What this message answers, when it is a reply. */
  quote?: RepliedTo | null;
  onOpenQuote?: (messageId: string) => void;
}

export const MessageRow = memo(function MessageRow({
  msg,
  currentUserId,
  bubbles,
  groupStart,
  groupEnd,
  showNames,
  seen,
  handlers,
  quote,
  onOpenQuote,
}: MessageRowProps) {
  const isOwn = msg.sender?.id === currentUserId;
  const pending = !!msg._optimistic && !msg._failed;
  const canEdit = canEditMessage(msg, currentUserId);
  const reactions = msg.reactions ?? [];
  const confirmed = !msg._optimistic;
  const [showMeta, setShowMeta] = useState(false);
  const longPress = useLongPress(confirmed && bubbles ? () => handlers.onOpenActions?.(msg) : undefined);
  const name = msg.sender?.name || t("common.unknown");
  const hasText = !msg.attachmentUrl && !msg._uploading;
  const time = timeLabel(msg.created_at);
  const ts = fullTimestamp(msg.created_at);
  const failed = !!msg._failed;
  const autoTranslate = useAutoTranslate();
  const translation = useMessageTranslation(hasText && !isOwn && !msg.deleted ? msg : null, autoTranslate);
  const [showOriginal, setShowOriginal] = useState(false);
  const translated = translation?.status === "translated" ? translation : null;

  if (msg.deleted) {
    return (
      <DeletedRow
        msg={msg}
        bubbles={bubbles}
        isOwn={isOwn}
        groupStart={groupStart}
        name={msg.sender?.name || ""}
      />
    );
  }

  const content = hasText ? (
    <>
      <p
        className="text-[15px] md:text-sm whitespace-pre-wrap break-words leading-relaxed [overflow-wrap:anywhere]"
        lang={translated && !showOriginal ? undefined : translated?.sourceLang || undefined}
      >
        <RichText text={translated && !showOriginal ? translated.text : msg.content} />
      </p>
      {translated && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            setShowOriginal((v) => !v);
          }}
          className="mt-0.5 inline-flex min-h-[28px] items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground hover:underline underline-offset-2"
          data-testid="chat-translation-toggle"
        >
          <span aria-hidden>文A</span>
          {showOriginal
            ? t("chat.translate.seeTranslation")
            : t("chat.translate.translatedFrom", { lang: languageName(translated.sourceLang) })}
          {!showOriginal && <span aria-hidden>·</span>}
          {!showOriginal && <span className="underline underline-offset-2">{t("chat.translate.seeOriginal")}</span>}
        </button>
      )}
    </>
  ) : (
    <AttachmentView msg={msg} own={bubbles && isOwn && !isImageMsg(msg)} />
  );

  const quoted = quote ? <Quote quote={quote} currentUserId={currentUserId} own={bubbles && isOwn} onOpen={onOpenQuote && (() => onOpenQuote(quote.id))} /> : null;

  // ---------------- phones: chat bubbles ----------------
  if (bubbles) {
    const align = isOwn ? "end" : "start";
    const bubbleCls = isOwn
      ? "bg-primary text-primary-foreground"
      : "bg-card text-card-foreground border";
    // Joined corners inside a run, a small "tail" corner on the last bubble.
    const corner = isOwn
      ? `${groupStart ? "" : "rounded-tr-md"} ${groupEnd ? "rounded-br-sm" : "rounded-br-md"}`
      : `${groupStart ? "" : "rounded-tl-md"} ${groupEnd ? "rounded-bl-sm" : "rounded-bl-md"}`;
    const imageOnly = isImageMsg(msg);
    return (
      <div className={`flex gap-2 px-3 ${isOwn ? "justify-end" : "justify-start"} ${groupStart ? "mt-3" : "mt-0.5"}`}>
        {!isOwn && (
          <div className="w-8 shrink-0 flex items-end">
            {groupEnd && <ChatAvatar name={name} userId={msg.sender?.id} url={msg.sender?.avatar_url} size="sm" />}
          </div>
        )}
        <div className={`min-w-0 max-w-[82%] flex flex-col ${isOwn ? "items-end" : "items-start"}`}>
          {!isOwn && showNames && groupStart && (
            <span className="text-xs font-semibold text-muted-foreground px-3 mb-0.5 truncate max-w-full">{name}</span>
          )}
          <div
            {...longPress.props}
            role="button"
            tabIndex={0}
            aria-haspopup={confirmed ? "dialog" : undefined}
            aria-label={t(msg.isEdited ? "chat.row.bubbleLabelEdited" : "chat.row.bubbleLabel", { who: isOwn ? t("chat.row.you") : name, time: ts, body: hasText ? msg.content : msg.attachmentName ?? t("chat.row.attachmentLower") })}
            onClick={(e) => {
              if (longPress.fired.current) return;
              if ((e.target as HTMLElement).closest("a,button")) return;
              setShowMeta((v) => !v);
            }}
            onKeyDown={(e) => {
              if ((e.key === "Enter" || e.key === " ") && e.target === e.currentTarget && confirmed) {
                e.preventDefault();
                handlers.onOpenActions?.(msg);
              }
            }}
            className={`relative max-w-full rounded-2xl ${corner} ${imageOnly ? "p-1" : "px-3 py-2"} ${bubbleCls} ${
              pending ? "opacity-70" : ""
            } ${failed ? "ring-1 ring-destructive" : ""} select-none [-webkit-touch-callout:none] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring`}
          >
            {quoted && <div className={imageOnly ? "px-1 pt-1" : ""}>{quoted}</div>}
            {content}
            <span
              className={`flex items-center justify-end gap-1 mt-0.5 text-[11px] leading-none ${
                imageOnly ? "px-1.5 pb-0.5" : ""
              } ${isOwn ? "text-primary-foreground/75" : "text-muted-foreground"}`}
            >
              {msg.isEdited && confirmed && <EditedMarker messageId={msg.id} own={isOwn} />}
              <time dateTime={msg.created_at}>{time}</time>
              {pending && <Loader2 className="w-3 h-3 animate-spin motion-reduce:animate-none" aria-label={t("chat.row.sending")} />}
              {seen !== undefined && confirmed && <Receipt seen={seen} />}
            </span>
          </div>
          {showMeta && (
            <span className="text-[11px] text-muted-foreground px-2 mt-0.5">{ts}</span>
          )}
          {failed && (
            <FailedNotice msg={msg} onRetry={() => handlers.onRetry(msg.id)} onDiscard={() => handlers.onDiscard(msg.id)} align={align} />
          )}
          {confirmed && (
            <ReactionChips reactions={reactions} currentUserId={currentUserId} onToggle={handlers.onReact && ((e) => handlers.onReact!(msg.id, e))} showAdd={false} align={align} />
          )}
        </div>
      </div>
    );
  }

  // ---------------- desktop: compact list ----------------
  return (
    <div
      className={`group relative flex gap-3 px-4 md:px-5 py-0.5 hover:bg-muted/50 focus-within:bg-muted/50 transition-colors motion-reduce:transition-none ${
        groupStart ? "mt-2 pt-1.5" : ""
      }`}
    >
      <div className="w-9 shrink-0">
        {groupStart ? (
          <div className="pt-0.5">
            <ChatAvatar name={name} userId={msg.sender?.id} url={msg.sender?.avatar_url} size="md" />
          </div>
        ) : (
          <time
            dateTime={msg.created_at}
            title={ts}
            className="flex justify-end whitespace-nowrap text-[10px] leading-6 text-muted-foreground opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 select-none tabular-nums"
          >
            {time}
          </time>
        )}
      </div>
      <div className="min-w-0 flex-1">
        {groupStart && (
          <div className="flex items-baseline gap-2 min-w-0">
            <span className="font-semibold text-sm truncate">{isOwn ? `${name}` : name}</span>
            <time dateTime={msg.created_at} title={ts} className="text-xs text-muted-foreground shrink-0 tabular-nums">
              {time}
            </time>
          </div>
        )}
        {quoted && <div className="mb-0.5 max-w-xl">{quoted}</div>}
        <div className={`flex items-end gap-1.5 min-w-0 ${pending ? "opacity-60" : ""}`}>
          <div className="min-w-0">{content}</div>
          {msg.isEdited && confirmed && (
            <span className="shrink-0 mb-0.5">
              <EditedMarker messageId={msg.id} />
            </span>
          )}
          {pending && <Loader2 className="w-3.5 h-3.5 mb-1 shrink-0 animate-spin motion-reduce:animate-none text-muted-foreground" aria-label={t("chat.row.sending")} />}
          {seen !== undefined && confirmed && (
            <Receipt seen={seen} className={`mb-1 ${seen ? "text-primary dark:text-gold" : "text-muted-foreground"}`} />
          )}
        </div>
        {failed && (
          <FailedNotice msg={msg} onRetry={() => handlers.onRetry(msg.id)} onDiscard={() => handlers.onDiscard(msg.id)} align="start" />
        )}
        {confirmed && (
          <ReactionChips reactions={reactions} currentUserId={currentUserId} onToggle={handlers.onReact && ((e) => handlers.onReact!(msg.id, e))} showAdd align="start" />
        )}
      </div>
      {confirmed && <HoverToolbar msg={msg} canEdit={canEdit} handlers={handlers} />}
    </div>
  );
});

function DeletedRow({
  msg,
  bubbles,
  isOwn,
  groupStart,
  name,
}: {
  msg: ChatMessage;
  bubbles: boolean;
  isOwn: boolean;
  groupStart: boolean;
  name: string;
}) {
  const time = timeLabel(msg.created_at);
  const ts = fullTimestamp(msg.created_at);
  const label = (
    <span className="inline-flex items-center gap-1.5 text-sm italic text-muted-foreground" data-deleted-message>
      <Ban className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
      {t("chat.row.deleted")}
    </span>
  );
  if (bubbles) {
    return (
      <div className={`flex gap-2 px-3 ${isOwn ? "justify-end" : "justify-start"} ${groupStart ? "mt-3" : "mt-0.5"}`}>
        {!isOwn && <div className="w-8 shrink-0" />}
        <div className={`min-w-0 max-w-[82%] flex flex-col ${isOwn ? "items-end" : "items-start"}`}>
          <div
            className="rounded-2xl border border-dashed px-3 py-2 bg-transparent"
            aria-label={t("chat.row.deletedLabel", { who: isOwn ? t("chat.row.you") : name || t("chat.typing.someone"), time: ts })}
            role="note"
          >
            {label}
            <span className="flex justify-end mt-0.5 text-[11px] leading-none text-muted-foreground">
              <time dateTime={msg.created_at}>{time}</time>
            </span>
          </div>
        </div>
      </div>
    );
  }
  return (
    <div className={`relative flex gap-3 px-4 md:px-5 py-0.5 ${groupStart ? "mt-2 pt-1.5" : ""}`}>
      <div className="w-9 shrink-0">
        {groupStart && name ? (
          <div className="pt-0.5">
            <ChatAvatar name={name} userId={msg.sender?.id} url={msg.sender?.avatar_url} size="md" />
          </div>
        ) : null}
      </div>
      <div className="min-w-0 flex-1">
        {groupStart && name && (
          <div className="flex items-baseline gap-2 min-w-0">
            <span className="font-semibold text-sm truncate">{name}</span>
            <time dateTime={msg.created_at} title={ts} className="text-xs text-muted-foreground shrink-0 tabular-nums">
              {time}
            </time>
          </div>
        )}
        <div className="flex items-baseline gap-2" title={ts}>
          {label}
          {!(groupStart && name) && (
            <time dateTime={msg.created_at} className="text-[11px] text-muted-foreground tabular-nums">
              {time}
            </time>
          )}
        </div>
      </div>
    </div>
  );
}

function isImageMsg(msg: ChatMessage): boolean {
  return !!(msg.attachmentUrl || msg._uploading) && (msg.attachmentType ?? "").startsWith("image/");
}
