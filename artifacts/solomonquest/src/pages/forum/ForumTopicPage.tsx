import { useMyFeatures } from "@/lib/roleFeatures";
import { ReadOnlyNote } from "@/components/layout/FeatureOff";
import { LoadFailed } from "@/components/common/States";
import { loadFailed, okJson } from "@/lib/okJson";
import { useState, useEffect, useRef, useCallback } from "react";
import { RoleLayout } from "@/components/layout/RoleLayout";
import { SafeImage } from "@/components/common/SafeImage";
import { useAuth } from "@/contexts/AuthContext";
import { supabase } from "@/lib/supabase";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Separator } from "@/components/ui/separator";
import { MentionTextarea } from "@/components/forum/MentionTextarea";
import { toast } from "sonner";
import { useLocation, useParams } from "wouter";
import {
  ArrowLeft,
  Pin,
  BookOpen,
  School,
  Clock,
  MessageSquare,
  Trash2,
  Send,
  SmilePlus,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { t } from "@/i18n";
import { formatDate as formatDateI18n } from "@/i18n/format";
import { tRich } from "@/components/common/RichText";

// ─── API helper ──────────────────────────────────────────────────────────────

async function apiFetch(url: string, options: RequestInit = {}) {
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token ?? "";
  return fetch(url, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
      ...(options.headers ?? {}),
    },
  });
}

// ─── Types ────────────────────────────────────────────────────────────────────

type ReactionType = "like" | "heart" | "celebrate";

interface ReactionCounts {
  like: number;
  heart: number;
  celebrate: number;
}

interface ForumTopic {
  id: string;
  title: string;
  content: string;
  coverImage?: string | null;
  author_id: string;
  author_name: string;
  author_avatar_url?: string | null;
  created_at: string;
  updated_at: string;
  reaction_counts: ReactionCounts;
  // A user only ever has one active reaction per topic/comment (enforced
  // by a unique index on (topic_id, user_id) / (comment_id, user_id)) —
  // this is which one, or null if they haven't reacted.
  my_reaction: ReactionType | null;
  course_id: string | null;
  course_name?: string | null;
  program_id: string | null;
  is_pinned: boolean;
  school_id: string;
}

interface ForumComment {
  id: string;
  topic_id: string;
  content: string;
  author_id: string;
  author_name: string;
  author_avatar_url?: string | null;
  created_at: string;
  reaction_counts: ReactionCounts;
  my_reaction: ReactionType | null;
}

function defaultReactionCounts(): ReactionCounts {
  return { like: 0, heart: 0, celebrate: 0 };
}

/** Translates the API's camelCase response into the shape this page renders. */
function normalizeTopic(raw: any): ForumTopic {
  const authorName =
    [raw.postedByProfile?.first_name, raw.postedByProfile?.last_name].filter(Boolean).join(" ") ||
    t("common.unknown");
  return {
    id: raw.id,
    title: raw.title,
    content: raw.content ?? "",
    coverImage: raw.coverImage ?? null,
    author_id: raw.postedBy,
    author_name: authorName,
    author_avatar_url: raw.postedByProfile?.avatar_url ?? null,
    created_at: raw.createdAt,
    updated_at: raw.updatedAt,
    reaction_counts: { ...defaultReactionCounts(), ...raw.reactionCounts },
    my_reaction: raw.myReaction ?? null,
    course_id: raw.courseId ?? null,
    course_name: null,
    program_id: raw.programId ?? null,
    is_pinned: !!raw.isPinned,
    school_id: raw.schoolId,
  };
}

function normalizeComment(raw: any): ForumComment {
  const authorName =
    [raw.postedByProfile?.first_name, raw.postedByProfile?.last_name].filter(Boolean).join(" ") ||
    t("common.unknown");
  return {
    id: raw.id,
    topic_id: raw.topicId,
    content: raw.content ?? "",
    author_id: raw.postedBy,
    author_name: authorName,
    author_avatar_url: raw.postedByProfile?.avatar_url ?? null,
    created_at: raw.createdAt,
    reaction_counts: { ...defaultReactionCounts(), ...raw.reactionCounts },
    my_reaction: raw.myReaction ?? null,
  };
}

// ─── Utilities ────────────────────────────────────────────────────────────────

function formatDate(dateStr: string) {
  return formatDateI18n(dateStr, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function formatRelative(dateStr: string) {
  const date = new Date(dateStr);
  const now = new Date();
  const diffMs = now.getTime() - date.getTime();
  const diffMins = Math.floor(diffMs / 60_000);
  const diffHours = Math.floor(diffMins / 60);
  const diffDays = Math.floor(diffHours / 24);
  if (diffMins < 1) return t("forum.time.justNow");
  if (diffMins < 60) return t("forum.time.minutesAgo", { count: diffMins });
  if (diffHours < 24) return t("forum.time.hoursAgo", { count: diffHours });
  if (diffDays < 7) return t("forum.time.daysAgo", { count: diffDays });
  return formatDate(dateStr);
}

function getInitials(name: string) {
  return name
    .split(" ")
    .map((p) => p[0] ?? "")
    .slice(0, 2)
    .join("")
    .toUpperCase();
}

function defaultReactions(): ReactionCounts {
  return { like: 0, heart: 0, celebrate: 0 };
}

// ─── Avatar ───────────────────────────────────────────────────────────────────

function Avatar({
  name,
  url,
  size = "md",
}: {
  name: string;
  url?: string | null;
  size?: "sm" | "md" | "lg";
}) {
  const dim =
    size === "sm"
      ? "w-7 h-7 text-[11px]"
      : size === "lg"
      ? "w-11 h-11 text-sm"
      : "w-9 h-9 text-xs";
  const initials = (
    <div
      className={cn(
        "rounded-full bg-primary/10 text-primary font-bold flex items-center justify-center shrink-0 select-none",
        dim
      )}
    >
      {getInitials(name)}
    </div>
  );
  // A dead avatar URL shows the initials instead of a broken-image icon.
  return (
    <SafeImage
      src={url || undefined}
      alt=""
      className={cn("rounded-full object-cover shrink-0 border border-border", dim)}
      fallback={initials}
    />
  );
}

// ─── Reaction Bar ─────────────────────────────────────────────────────────────

const REACTIONS: { type: ReactionType; emoji: string; labelKey: string }[] = [
  { type: "like", emoji: "👍", labelKey: "forum.topic.like" },
  { type: "heart", emoji: "❤️", labelKey: "forum.topic.love" },
  { type: "celebrate", emoji: "🎉", labelKey: "forum.topic.celebrate" },
];

function ReactionBar({
  counts,
  myReaction,
  onReact,
  disabled,
}: {
  counts: ReactionCounts;
  myReaction: ReactionType | null;
  onReact: (type: ReactionType) => void;
  disabled?: boolean;
}) {
  return (
    <div className="flex items-center gap-1.5 flex-wrap">
      {REACTIONS.map(({ type, emoji, labelKey }) => {
        const count = counts[type] ?? 0;
        const active = myReaction === type;
        return (
          <button
            key={type}
            onClick={() => onReact(type)}
            disabled={disabled}
            type="button"
            title={t(labelKey)}
            aria-label={count > 0 ? `${t(labelKey)}, ${count}` : t(labelKey)}
            aria-pressed={active}
            className={cn(
              "inline-flex items-center gap-1 px-2.5 py-1 min-h-9 sm:min-h-0 rounded-full text-xs font-medium border transition-all",
              "hover:scale-105 active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
              active
                ? "bg-primary/10 border-primary/40 text-primary"
                : "bg-background border-border text-muted-foreground hover:border-primary/30 hover:text-foreground",
              disabled && "opacity-50 cursor-not-allowed"
            )}
          >
            <span className="text-base leading-none">{emoji}</span>
            {count > 0 && <span>{count}</span>}
          </button>
        );
      })}
    </div>
  );
}

// ─── Comment Card ─────────────────────────────────────────────────────────────

function CommentCard({
  comment,
  currentUserId,
  onDelete,
  onReact,
}: {
  comment: ForumComment;
  currentUserId?: string;
  onDelete: (id: string) => void;
  onReact: (commentId: string, type: ReactionType) => void;
}) {
  const { forum_post: mayPost } = useMyFeatures();
  const [reacting, setReacting] = useState(false);
  const isOwn = currentUserId && comment.author_id === currentUserId;

  async function handleReact(type: ReactionType) {
    setReacting(true);
    await onReact(comment.id, type);
    setReacting(false);
  }

  return (
    <div className="flex gap-3 group">
      {/* Avatar */}
      <div className="pt-0.5">
        <Avatar name={comment.author_name} url={comment.author_avatar_url} size="sm" />
      </div>

      {/* Bubble */}
      <div className="flex-1 min-w-0">
        <div className="rounded-xl bg-muted/50 border border-border/60 px-4 py-3 space-y-2">
          {/* Header */}
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-2 text-xs">
              <span className="font-semibold text-foreground">{comment.author_name}</span>
              <span className="text-muted-foreground">·</span>
              <span className="text-muted-foreground flex items-center gap-1">
                <Clock size={10} />
                {formatRelative(comment.created_at)}
              </span>
            </div>
            {isOwn && (
              <button
                onClick={() => onDelete(comment.id)}
                className={cn(
                  "opacity-0 group-hover:opacity-100 focus-visible:opacity-100 transition-opacity",
                  "text-muted-foreground hover:text-destructive text-xs flex items-center gap-1 rounded px-1.5 py-0.5",
                  "hover:bg-destructive/10 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                )}
                title={t("forum.topic.deleteComment")}
              >
                <Trash2 size={12} />
                {t("common.delete")}
              </button>
            )}
          </div>

          {/* Content */}
          <p className="text-sm leading-relaxed whitespace-pre-wrap text-foreground">
            {comment.content}
          </p>
        </div>

        {/* Reaction bar below bubble */}
        <div className="mt-2 pl-1">
          <ReactionBar
            counts={comment.reaction_counts ?? defaultReactions()}
            myReaction={comment.my_reaction}
            onReact={handleReact}
            disabled={!mayPost || reacting}
          />
        </div>
      </div>
    </div>
  );
}

// ─── Main Page ────────────────────────────────────────────────────────────────

/** Inside the viewer's role layout (sidebar, app bar, phone tab bar). */
export default function ForumTopicPage() {
  return (
    <RoleLayout>
      <ForumTopicPageContent />
    </RoleLayout>
  );
}

function ForumTopicPageContent() {
  const { forum_post: mayPost } = useMyFeatures();
  const { user } = useAuth();
  // Router registers this page as /forum/topics/:id — reading `topicId`
  // here was always undefined, so the topic never loaded.
  const params = useParams<{ id: string }>();
  const topicId = params.id ?? "";
  const [, setLocation] = useLocation();

  const [topic, setTopic] = useState<ForumTopic | null>(null);
  const [comments, setComments] = useState<ForumComment[]>([]);
  const [isLoadingTopic, setIsLoadingTopic] = useState(true);
  const [isLoadingComments, setIsLoadingComments] = useState(true);
  const [newComment, setNewComment] = useState("");
  const [mentionedUserIds, setMentionedUserIds] = useState<string[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [topicReacting, setTopicReacting] = useState(false);
  const [deletingIds, setDeletingIds] = useState<Set<string>>(new Set());

  const channelRef = useRef<ReturnType<typeof supabase.channel> | null>(null);
  const commentEndRef = useRef<HTMLDivElement>(null);

  // ── Fetch topic (the single GET returns the topic's own comments too,
  // there is no separate "list comments" endpoint) ──
  const [failed, setFailed] = useState(false);
  /** `quiet`: the page stays as it is meanwhile (it went blank after every reply, and the place on it was lost). */
  const fetchTopic = useCallback(async (quiet = false) => {
    if (!topicId) return;
    if (!quiet) {
      setIsLoadingTopic(true);
      setIsLoadingComments(true);
      setFailed(false);
    }
    try {
      const res = await apiFetch(`/api/forum/topics/${topicId}`);
      const raw = await okJson(res);
      setTopic(normalizeTopic(raw));
      setComments(((raw.comments ?? []) as any[]).map(normalizeComment));
    } catch (err: any) {
      if (!quiet) setFailed(loadFailed(err));
    } finally {
      setIsLoadingTopic(false);
      setIsLoadingComments(false);
    }
  }, [topicId]);


  // ── Realtime subscription ──
  useEffect(() => {
    if (!topicId) return;

    const channel = supabase
      .channel(`forum_topic_${topicId}`)
      .on(
        "postgres_changes",
        {
          event: "INSERT",
          schema: "public",
          table: "forum_comments",
          filter: `topic_id=eq.${topicId}`,
        },
        // The row alone carries no name to show: read the replies again, quietly.
        () => void fetchTopic(true)
      )
      .on(
        "postgres_changes",
        {
          event: "DELETE",
          schema: "public",
          table: "forum_comments",
          filter: `topic_id=eq.${topicId}`,
        },
        (payload) => {
          const deleted = payload.old as { id: string };
          setComments((prev) => prev.filter((c) => c.id !== deleted.id));
        }
      )
      .subscribe();

    channelRef.current = channel;
    return () => {
      supabase.removeChannel(channel);
      channelRef.current = null;
    };
  }, [topicId, fetchTopic]);

  useEffect(() => {
    void fetchTopic();
  }, [fetchTopic]);

  // ── Topic reaction ──
  // A user only ever has one active reaction per topic (server-enforced,
  // see forum-reaction-indexes.sql), so picking a new one replaces the old
  // rather than adding to it, and clicking the active one clears it.
  async function handleTopicReact(type: ReactionType) {
    if (!topic) return;
    setTopicReacting(true);

    const prevCounts = topic.reaction_counts;
    const prevMyReaction = topic.my_reaction;
    const turningOff = prevMyReaction === type;

    // Optimistic update
    setTopic((prev) => {
      if (!prev) return prev;
      const counts = { ...prev.reaction_counts };
      if (prev.my_reaction) counts[prev.my_reaction] = Math.max(0, (counts[prev.my_reaction] ?? 0) - 1);
      if (!turningOff) counts[type] = (counts[type] ?? 0) + 1;
      return { ...prev, reaction_counts: counts, my_reaction: turningOff ? null : type };
    });

    try {
      const res = await apiFetch(`/api/forum/topics/${topicId}/react`, {
        method: "POST",
        body: JSON.stringify({ reaction: type }),
      });
      if (!res.ok) throw new Error(t("forum.topic.reactFailed"));
      const data = await res.json().catch(() => null);
      if (data?.reactionCounts) {
        setTopic((prev) =>
          prev ? { ...prev, reaction_counts: data.reactionCounts, my_reaction: data.myReaction ?? null } : prev
        );
      }
    } catch (err: any) {
      setTopic((prev) => (prev ? { ...prev, reaction_counts: prevCounts, my_reaction: prevMyReaction } : prev));
      toast.error(err?.message ?? t("forum.topic.reactError"));
    } finally {
      setTopicReacting(false);
    }
  }

  // ── Comment reaction ──
  async function handleCommentReact(commentId: string, type: ReactionType) {
    const comment = comments.find((c) => c.id === commentId);
    if (!comment) return;

    const prevCounts = comment.reaction_counts;
    const prevMyReaction = comment.my_reaction;
    const turningOff = prevMyReaction === type;

    // Optimistic update
    setComments((prev) =>
      prev.map((c) => {
        if (c.id !== commentId) return c;
        const counts = { ...c.reaction_counts };
        if (c.my_reaction) counts[c.my_reaction] = Math.max(0, (counts[c.my_reaction] ?? 0) - 1);
        if (!turningOff) counts[type] = (counts[type] ?? 0) + 1;
        return { ...c, reaction_counts: counts, my_reaction: turningOff ? null : type };
      })
    );

    try {
      const res = await apiFetch(`/api/forum/comments/${commentId}/react`, {
        method: "POST",
        body: JSON.stringify({ reaction: type }),
      });
      if (!res.ok) throw new Error(t("forum.topic.reactFailed"));
      const data = await res.json().catch(() => null);
      if (data?.reactionCounts) {
        setComments((prev) =>
          prev.map((c) =>
            c.id === commentId ? { ...c, reaction_counts: data.reactionCounts, my_reaction: data.myReaction ?? null } : c
          )
        );
      }
    } catch (err: any) {
      setComments((prev) =>
        prev.map((c) => (c.id === commentId ? { ...c, reaction_counts: prevCounts, my_reaction: prevMyReaction } : c))
      );
      toast.error(err?.message ?? t("forum.topic.reactError"));
    }
  }

  // ── Delete comment ──
  async function handleDeleteComment(commentId: string) {
    if (!window.confirm(t("forum.topic.confirmDelete"))) return;
    setDeletingIds((prev) => new Set(prev).add(commentId));
    try {
      const res = await apiFetch(`/api/forum/comments/${commentId}`, {
        method: "DELETE",
      });
      if (!res.ok) throw new Error(t("forum.topic.deleteFailed"));
      setComments((prev) => prev.filter((c) => c.id !== commentId));
      toast.success(t("forum.topic.deleted"));
    } catch (err: any) {
      toast.error(err?.message ?? t("forum.topic.deleteError"));
    } finally {
      setDeletingIds((prev) => {
        const next = new Set(prev);
        next.delete(commentId);
        return next;
      });
    }
  }

  // ── Submit comment ──
  async function handleSubmitComment(e: React.FormEvent) {
    e.preventDefault();
    if (!newComment.trim()) return toast.error(t("forum.topic.empty"));
    setSubmitting(true);
    try {
      const res = await apiFetch(`/api/forum/topics/${topicId}/comments`, {
        method: "POST",
        body: JSON.stringify({ content: newComment.trim(), mentionedUserIds }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error((err as any).error ?? (err as any).message ?? t("forum.topic.postFailed"));
      }
      setNewComment("");
      setMentionedUserIds([]);
      await fetchTopic(true);
      toast.success(t("forum.topic.posted"));
      setTimeout(() => commentEndRef.current?.scrollIntoView({ behavior: "smooth" }), 200);
    } catch (err: any) {
      toast.error(err?.message ?? t("forum.topic.postError"));
    } finally {
      setSubmitting(false);
    }
    return;
  }

  // ─────────────────────────────────────────────────────────────────────────────
  // Loading state
  // ─────────────────────────────────────────────────────────────────────────────

  if (isLoadingTopic) {
    return (
      <div className="max-w-3xl mx-auto md:py-2 space-y-6">
        <Skeleton className="h-4 w-28" />
        <div className="rounded-xl border bg-card p-6 space-y-4">
          <Skeleton className="h-7 w-3/4" />
          <Skeleton className="h-4 w-40" />
          <Skeleton className="h-4 w-full" />
          <Skeleton className="h-4 w-5/6" />
          <Skeleton className="h-4 w-4/6" />
          <div className="flex gap-2 pt-2">
            <Skeleton className="h-8 w-16 rounded-full" />
            <Skeleton className="h-8 w-16 rounded-full" />
            <Skeleton className="h-8 w-16 rounded-full" />
          </div>
        </div>
        <div className="space-y-4">
          {[1, 2].map((i) => (
            <div key={i} className="flex gap-3">
              <Skeleton className="w-7 h-7 rounded-full shrink-0" />
              <div className="flex-1 space-y-2">
                <Skeleton className="h-3 w-32" />
                <Skeleton className="h-16 rounded-xl" />
              </div>
            </div>
          ))}
        </div>
      </div>
    );
  }

  if (!topic && failed) return <LoadFailed onRetry={() => void fetchTopic()} />;

  if (!topic) {
    return (
      <div className="max-w-3xl mx-auto py-20 flex flex-col items-center gap-4 text-muted-foreground">
        <MessageSquare size={48} className="opacity-20" />
        <p className="text-lg font-semibold">{t("forum.topic.notFound")}</p>
        <Button variant="outline" onClick={() => setLocation("/forum")}>
          <ArrowLeft size={15} className="mr-1.5" />
          {t("forum.topic.back")}
        </Button>
      </div>
    );
  }

  // ─────────────────────────────────────────────────────────────────────────────
  // Render
  // ─────────────────────────────────────────────────────────────────────────────

  return (
    <div className="max-w-3xl mx-auto md:py-2 space-y-6">
      {/* ── Back navigation ── */}
      <button
        onClick={() => setLocation("/forum")}
        className="inline-flex items-center gap-1.5 min-h-10 text-sm text-muted-foreground hover:text-foreground transition-colors group"
      >
        <ArrowLeft
          size={15}
          className="group-hover:-translate-x-0.5 transition-transform"
        />
        {t("forum.topic.back")}
      </button>

      {/* ── Topic card ── */}
      <div className="rounded-xl border bg-card overflow-hidden">
        {/* Topic header */}
        <div className="px-6 pt-6 pb-5 space-y-3">
          {/* Badges row */}
          <div className="flex items-center gap-2 flex-wrap">
            {topic.is_pinned && (
              <Badge className="bg-warning/10 text-warning border-0 gap-1 text-xs">
                <Pin size={10} />
                {t("forum.pinned")}
              </Badge>
            )}
            {topic.course_id ? (
              <Badge className="bg-primary/10 text-primary border-0 gap-1 text-xs hover:bg-primary/10">
                <BookOpen size={10} />
                {topic.course_name ?? t("forum.new.class")}
              </Badge>
            ) : topic.program_id ? (
              <Badge className="bg-primary/10 text-primary border-0 gap-1 text-xs hover:bg-primary/20">
                <BookOpen size={10} />
                {t("forum.program")}
              </Badge>
            ) : (
              <Badge className="bg-success/10 text-success border-0 gap-1 text-xs hover:bg-success/20">
                <School size={10} />
                {t("forum.schoolWide")}
              </Badge>
            )}
          </div>

          {/* Cover image */}
          {topic.coverImage && (
            <div className="hidden has-[img]:block w-full h-44 sm:h-64 rounded-lg overflow-hidden border border-border bg-muted">
              <SafeImage src={topic.coverImage} alt="" className="w-full h-full object-cover" />
            </div>
          )}

          {/* Title */}
          <h1 className="text-xl font-bold leading-snug text-foreground">{topic.title}</h1>

          {/* Author + date */}
          <div className="flex items-center gap-3">
            <Avatar name={topic.author_name} url={topic.author_avatar_url} size="md" />
            <div>
              <p className="text-sm font-semibold text-foreground leading-none">
                {topic.author_name}
              </p>
              <p className="text-xs text-muted-foreground mt-0.5 flex items-center gap-1">
                <Clock size={10} />
                {formatDate(topic.created_at)}
              </p>
            </div>
          </div>
        </div>

        <Separator />

        {/* Topic body */}
        <div className="px-6 py-5">
          <p className="text-sm leading-relaxed whitespace-pre-wrap text-foreground">
            {topic.content}
          </p>
        </div>

        <Separator />

        {/* Reactions */}
        <div className="px-6 py-4">
          <div className="flex items-center gap-3">
            <span className="text-xs text-muted-foreground font-medium flex items-center gap-1">
              <SmilePlus size={13} />
              {t("forum.topic.react")}
            </span>
            <ReactionBar
              counts={topic.reaction_counts ?? defaultReactions()}
              myReaction={topic.my_reaction}
              onReact={handleTopicReact}
              disabled={!mayPost || topicReacting}
            />
          </div>
        </div>
      </div>

      {/* ── Comments section ── */}
      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-base font-semibold flex items-center gap-2">
            <MessageSquare size={16} className="text-primary" />
            {isLoadingComments
              ? t("forum.topic.repliesHeading")
              : t("forum.topic.repliesCount", { count: comments.length })}
          </h2>
        </div>

        {isLoadingComments ? (
          <div className="space-y-4">
            {[1, 2, 3].map((i) => (
              <div key={i} className="flex gap-3">
                <Skeleton className="w-7 h-7 rounded-full shrink-0 mt-0.5" />
                <div className="flex-1 space-y-2">
                  <Skeleton className="h-3 w-28" />
                  <Skeleton className="h-14 rounded-xl" />
                  <div className="flex gap-2">
                    <Skeleton className="h-6 w-12 rounded-full" />
                    <Skeleton className="h-6 w-12 rounded-full" />
                  </div>
                </div>
              </div>
            ))}
          </div>
        ) : comments.length === 0 ? (
          <div className="rounded-xl border border-dashed bg-muted/20 py-12 flex flex-col items-center gap-2 text-muted-foreground">
            <MessageSquare size={32} className="opacity-30" />
            <p className="text-sm font-medium">{t("forum.topic.noReplies")}</p>
            <p className="text-xs">{t("forum.topic.beFirst")}</p>
          </div>
        ) : (
          <div className="space-y-5">
            {comments.map((comment) => (
              <CommentCard
                key={comment.id}
                comment={comment}
                currentUserId={user?.id}
                onDelete={handleDeleteComment}
                onReact={handleCommentReact}
              />
            ))}
            <div ref={commentEndRef} />
          </div>
        )}
      </div>

      {/* ── Add comment ── */}
      {!mayPost ? <ReadOnlyNote /> : user ? (
        <div className="rounded-xl border bg-card overflow-hidden">
          <div className="px-5 py-4 border-b bg-muted/20">
            <div className="flex items-center gap-3">
              <Avatar
                name={[user.firstName, user.lastName].filter(Boolean).join(" ") || t("forum.topic.me")}
                url={user.avatarUrl}
                size="sm"
              />
              <span className="text-sm font-medium text-foreground">
                {t("forum.topic.leaveReply")}
              </span>
            </div>
          </div>
          <form onSubmit={handleSubmitComment} className="p-4 space-y-3">
            <MentionTextarea
              placeholder={t("forum.topic.replyPlaceholder")}
              value={newComment}
              onChange={setNewComment}
              mentionedUserIds={mentionedUserIds}
              onMentionedUserIdsChange={setMentionedUserIds}
              disabled={submitting}
              className="min-h-[120px] resize-y text-sm border-border/60 focus:border-primary/50"
              onKeyDown={(e) => {
                // Ctrl/Cmd+Enter submits
                if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
                  e.preventDefault();
                  if (newComment.trim() && !submitting) {
                    handleSubmitComment(e as unknown as React.FormEvent);
                  }
                }
              }}
            />
            <div className="flex items-center justify-end sm:justify-between">
              <p className="hidden sm:block text-xs text-muted-foreground">
                {tRich("forum.topic.submitHint", {
                  ctrl: <kbd className="px-1 py-0.5 rounded border text-[10px] font-mono">Ctrl</kbd>,
                  enter: <kbd className="px-1 py-0.5 rounded border text-[10px] font-mono">Enter</kbd>,
                })}
              </p>
              <Button
                type="submit"
                disabled={submitting || !newComment.trim()}
                className="gap-2"
              >
                <Send size={14} />
                {submitting ? t("forum.topic.posting") : t("forum.topic.postReply")}
              </Button>
            </div>
          </form>
        </div>
      ) : (
        <div className="rounded-xl border border-dashed bg-muted/20 py-10 text-center text-muted-foreground">
          <p className="text-sm">{t("forum.topic.signIn")}</p>
        </div>
      )}
    </div>
  );
}
