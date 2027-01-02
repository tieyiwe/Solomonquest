import { useMyFeatures } from "@/lib/roleFeatures";
import { useCameBack } from "@/lib/cameBack";
import { useLatest } from "@/lib/latest";
import { LoadFailed } from "@/components/common/States";
import { useState, useEffect, useRef } from "react";
import { useAuth } from "@/contexts/AuthContext";
import { supabase } from "@/lib/supabase";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "sonner";
import { Send, Inbox, ArrowLeft, Search, Edit, Reply, Home } from "lucide-react";
import { Link, useLocation, useSearch } from "wouter";
import { announceNotificationsChanged } from "@/lib/notificationsClient";
import { isHelping } from "@/lib/helpSession";
import { dashboardPathForRole } from "@/lib/roleHome";
import { SchoolTopBar } from "@/components/schools/SchoolTopBar";
import { useIsMobile } from "@/hooks/use-mobile";
import { t } from "@/i18n";
import { formatDate as formatDateI18n, formatDateTime } from "@/i18n/format";
import { tRich } from "@/components/common/RichText";

async function apiFetch(url: string, options: RequestInit = {}) {
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token ?? "";
  return fetch(url, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer " + token,
      ...(options.headers ?? {}),
    },
  });
}

interface Message {
  id: string;
  from_user_id: string;
  to_user_id: string;
  subject: string;
  body: string;
  created_at: string;
  read: boolean;
  from_name?: string;
  from_email?: string;
  to_name?: string;
  to_email?: string;
}

interface UserResult {
  id: string;
  name: string;
  internal_email: string;
  /** For a super admin, who searches every school at once. */
  place?: string;
}

type ApiPerson = { id?: string; name?: string; internal_email?: string | null } | null | undefined;

// The backend (routes/messages.ts) returns { from_user: {id,name,...},
// to_user: {...}, is_read, body_preview | body } — not the flat
// from_user_id / from_name / read / body fields this page renders. Without
// this mapping every sender showed as blank, every message stayed unread,
// and list previews were empty. Raw internal_messages rows (the realtime
// INSERT payload) are handled too.
function normalizeMessage(raw: Record<string, any>): Message {
  const from = raw.from_user as ApiPerson;
  const to = raw.to_user as ApiPerson;
  return {
    id: raw.id,
    from_user_id: raw.from_user_id ?? from?.id ?? "",
    to_user_id: raw.to_user_id ?? to?.id ?? "",
    subject: raw.subject ?? "",
    body: raw.body ?? raw.body_preview ?? "",
    created_at: raw.created_at,
    read: raw.read ?? raw.is_read ?? false,
    from_name: raw.from_name ?? from?.name ?? undefined,
    from_email: raw.from_email ?? from?.internal_email ?? undefined,
    to_name: raw.to_name ?? to?.name ?? undefined,
    to_email: raw.to_email ?? to?.internal_email ?? undefined,
  };
}

// GET /users/search returns raw profile rows (first_name/last_name), not
// { name }; AvatarCircle/getInitials crashed on the undefined name.
function normalizeUser(raw: Record<string, any>): UserResult {
  const name =
    raw.name ?? `${raw.first_name ?? ""} ${raw.last_name ?? ""}`.trim();
  return {
    id: raw.id,
    name: name || raw.internal_email || t("common.unknown"),
    internal_email: raw.internal_email ?? "",
    place: raw.school_name ? (raw.is_owner ? `${t("superAdmin.assist.live.owner")} · ${raw.school_name}` : raw.school_name) : undefined,
  };
}

type Folder = "inbox" | "sent" | "search";
type PanelState = "empty" | "detail" | "compose";

function getInitials(name: string): string {
  return name
    .split(" ")
    .map((n) => n[0])
    .join("")
    .toUpperCase()
    .slice(0, 2);
}

function formatDate(dateStr: string): string {
  const date = new Date(dateStr);
  const now = new Date();
  const diff = now.getTime() - date.getTime();
  const days = Math.floor(diff / (1000 * 60 * 60 * 24));
  if (days === 0) {
    return formatDateI18n(date, { hour: "2-digit", minute: "2-digit" });
  } else if (days < 7) {
    return formatDateI18n(date, { weekday: "short" });
  } else {
    return formatDateI18n(date, { month: "short", day: "numeric" });
  }
}

function AvatarCircle({ name, size = 36 }: { name: string; size?: number }) {
  const colors = [
    "#6366f1", "#8b5cf6", "#ec4899", "#f59e0b", "#10b981", "#3b82f6",
  ];
  const color = colors[name.charCodeAt(0) % colors.length];
  return (
    <div
      style={{
        width: size,
        height: size,
        borderRadius: "50%",
        backgroundColor: color,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        color: "#fff",
        fontWeight: 700,
        fontSize: size * 0.38,
        flexShrink: 0,
      }}
    >
      {getInitials(name)}
    </div>
  );
}

const PAGE = 200;
const SEARCH_PAGES = 25;

/** One page of a folder. */
async function folderPage(folder: "inbox" | "sent", offset: number): Promise<Message[]> {
  const res = await apiFetch(`/api/messages/${folder}${offset ? `?offset=${offset}` : ""}`);
  if (!res.ok) throw new Error(String(res.status));
  const data = await res.json();
  return (Array.isArray(data) ? data : data.messages ?? []).map(normalizeMessage);
}
/** A folder to its end: a search of the newest 200 said "nothing" about an older message. */
async function wholeFolder(folder: "inbox" | "sent"): Promise<Message[]> {
  const rows: Message[] = [];
  for (let page = 0; page < SEARCH_PAGES; page++) {
    const got = await folderPage(folder, page * PAGE);
    rows.push(...got);
    if (got.length < PAGE) break;
  }
  return rows;
}

export default function MessagesPage() {
  const { user } = useAuth();
  const userId = user?.id ?? "";
  const isMobile = useIsMobile();

  const [, navigate] = useLocation();
  const { messages_send: maySend } = useMyFeatures();
  const openAsked = useRef(0);
  const [folder, setFolder] = useState<Folder>("inbox");
  // Which read failed ("" = none): the list then says so, not "No messages yet".
  const [failed, setFailed] = useState<"" | "folder" | "search">("");
  const [messages, setMessages] = useState<Message[]>([]);
  const [loading, setLoading] = useState(false);
  // The server gives PAGE at a time; a full page means there may be older ones.
  const [more, setMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const folderNow = useRef<Folder>("inbox");
  folderNow.current = folder;
  // What is on the page, and of which folder (a quiet read keeps its older pages).
  const messagesNow = useRef<Message[]>([]);
  messagesNow.current = messages;
  const shownFolder = useRef<Folder | null>(null);
  const [selectedMessage, setSelectedMessage] = useState<Message | null>(null);
  const [panelState, setPanelState] = useState<PanelState>("empty");
  const [searchQuery, setSearchQuery] = useState("");

  // Compose state
  const [composeTo, setComposeTo] = useState("");
  const [composeToUser, setComposeToUser] = useState<UserResult | null>(null);
  const [composeSubject, setComposeSubject] = useState("");
  const [composeBody, setComposeBody] = useState("");
  const [userSearchResults, setUserSearchResults] = useState<UserResult[]>([]);
  const [showUserDropdown, setShowUserDropdown] = useState(false);
  const [sending, setSending] = useState(false);
  const [replyContext, setReplyContext] = useState<Message | null>(null);

  const userSearchTimeout = useRef<ReturnType<typeof setTimeout> | null>(null);
  const dropdownRef = useRef<HTMLDivElement>(null);

  // Recent contacts (extracted from messages)
  const [recentContacts, setRecentContacts] = useState<UserResult[]>([]);

  useEffect(() => {
    if (!userId) return;
    fetchMessages();
  }, [folder, userId]);

  useEffect(() => {
    if (!userId) return;
    const channel = supabase
      .channel("messages")
      .on(
        "postgres_changes",
        {
          event: "INSERT",
          schema: "public",
          table: "internal_messages",
          filter: "to_user_id=eq." + userId,
        },
        (payload) => {
          // The row alone carries no names: the inbox is read again, quietly.
          const id = (payload.new as { id?: string }).id;
          void (async () => {
            const rows = folder === "inbox" ? await fetchMessages(true) : null;
            const fromName = rows?.find((m) => m.id === id)?.from_name || t("chat.typing.someone");
            toast.info(t("messages.newFrom", { name: fromName }));
          })();
        }
      )
      .subscribe();
    return () => {
      supabase.removeChannel(channel);
    };
  }, [userId, folder]);

  useCameBack(() => { if (userId && folder !== "search") void fetchMessages(true); });

  /** `quiet`: what is on the page stays there meanwhile, also when it can't be read. */
  const latestFolder = useLatest();
  async function fetchMessages(quiet = false): Promise<Message[] | null> {
    // Inbox and Sent pressed quickly one after the other: only the last one's list is shown.
    const stillWanted = latestFolder();
    // There is no /api/messages/search route (it was caught by
    // GET /messages/:id); the search folder is populated by searchMessages.
    if (!quiet) setFailed("");
    if (folder === "search") {
      setMessages([]);
      shownFolder.current = null;
      setMore(false);
      setLoading(false);
      return null;
    }
    if (!quiet) setLoading(true);
    // A quiet read can overtake the first one: with nothing on the page yet, its failure
    // is the only one there is, and the empty list would say "no messages".
    const failedNow = () => { if (!quiet || shownFolder.current !== folder) setFailed("folder"); };
    try {
      const endpoint =
        folder === "inbox" ? "/api/messages/inbox" : "/api/messages/sent";
      const res = await apiFetch(endpoint);
      if (!stillWanted()) return null;
      if (!res.ok) failedNow();
      else {
        const data = await res.json();
        const rows: Message[] = (Array.isArray(data) ? data : data.messages ?? []).map(normalizeMessage);
        if (!stillWanted()) return null;
        setFailed("");
        // Read again quietly: the older pages that were opened stay under it.
        const last = rows[rows.length - 1];
        const older = quiet && shownFolder.current === folder && last && rows.length >= PAGE ? messagesNow.current.filter((m) => m.created_at < last.created_at && !rows.some((r) => r.id === m.id)) : [];
        setMessages([...rows, ...older]);
        shownFolder.current = folder;
        if (!older.length) setMore(rows.length >= PAGE);
        // Build recent contacts
        const contacts: UserResult[] = [];
        const seen = new Set<string>();
        for (const m of rows) {
          const otherId =
            folder === "sent" ? m.to_user_id : m.from_user_id;
          if (!seen.has(otherId) && otherId !== userId) {
            seen.add(otherId);
            contacts.push({
              id: otherId,
              name:
                folder === "sent"
                  ? m.to_name ?? otherId
                  : m.from_name ?? otherId,
              internal_email:
                folder === "sent"
                  ? m.to_email ?? ""
                  : m.from_email ?? "",
            });
          }
        }
        setRecentContacts(contacts.slice(0, 5));
        return rows;
      }
    } catch {
      if (stillWanted()) failedNow();
    } finally {
      if (stillWanted()) setLoading(false);
    }
    return null;
  }

  async function loadOlder() {
    if (folder === "search") return;
    setLoadingMore(true);
    try {
      const older = await folderPage(folder, messages.length);
      if (folderNow.current !== folder) return;
      // One that arrived meanwhile moved the pages on by one: listed once.
      setMessages((prev) => [...prev, ...older.filter((m) => !prev.some((p) => p.id === m.id))]);
      setMore(older.length >= PAGE);
    } catch {
      toast.error(t("chat.errors.loadOlder"));
    } finally {
      setLoadingMore(false);
    }
  }

  async function searchMessages() {
    if (!searchQuery.trim()) return;
    const stillWanted = latestFolder();
    setLoading(true);
    setFailed("");
    try {
      // No server-side search endpoint exists; search the caller's own
      // inbox + sent folders client-side.
      const [inbox, sent] = await Promise.all([wholeFolder("inbox"), wholeFolder("sent")]);
      if (!stillWanted()) return;
      const rows = [...inbox, ...sent];
      const q = searchQuery.trim().toLowerCase();
      const seen = new Set<string>();
      setMessages(
        rows
          .filter((m) => {
            if (seen.has(m.id)) return false;
            seen.add(m.id);
            return [m.subject, m.body, m.from_name, m.to_name, m.from_email, m.to_email]
              .some((v) => (v ?? "").toLowerCase().includes(q));
          })
          .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))
      );
    } catch {
      if (stillWanted()) setFailed("search");
    } finally {
      if (stillWanted()) setLoading(false);
    }
  }

  function openCompose(reply?: Message, to?: UserResult) {
    setReplyContext(reply ?? null);
    if (reply) {
      // Answering a message I sent writes to its reader again: it was
      // addressed to its sender, me.
      const mine = reply.from_user_id === userId;
      const other = {
        id: mine ? reply.to_user_id : reply.from_user_id,
        name: (mine ? reply.to_name : reply.from_name) ?? "",
        internal_email: (mine ? reply.to_email : reply.from_email) ?? "",
      };
      setComposeToUser(other);
      setComposeTo(other.name || other.internal_email);
      setComposeSubject(
        reply.subject.startsWith("Re:") ? reply.subject : "Re: " + reply.subject
      );
    } else {
      setComposeToUser(null);
      setComposeTo("");
      setComposeSubject("");
      if (to) selectUser(to);
    }
    setComposeBody("");
    setPanelState("compose");
  }

  async function handleSend() {
    if (!composeToUser) {
      toast.error(t("messages.selectRecipient"));
      return;
    }
    if (!composeSubject.trim()) {
      toast.error(t("messages.subjectRequired"));
      return;
    }
    if (!composeBody.trim()) {
      toast.error(t("messages.bodyRequired"));
      return;
    }
    setSending(true);
    try {
      // The send route is POST /api/messages (there is no /messages/send).
      const res = await apiFetch("/api/messages", {
        method: "POST",
        body: JSON.stringify({
          to_user_id: composeToUser.id,
          subject: composeSubject,
          body: composeBody,
        }),
      });
      if (res.ok) {
        toast.success(t("messages.sent"));
        setPanelState("empty");
        setReplyContext(null);
        if (folder === "sent") fetchMessages();
      } else {
        const err = await res.json().catch(() => ({}));
        toast.error(err.error ?? t("messages.sendFailed"));
      }
    } catch {
      toast.error(t("messages.networkError"));
    } finally {
      setSending(false);
    }
  }

  const latestSearch = useLatest();
  async function handleUserSearch(query: string) {
    setComposeTo(query);
    setComposeToUser(null);
    const stillWanted = latestSearch();
    if (userSearchTimeout.current) clearTimeout(userSearchTimeout.current);
    if (!query.trim()) {
      setUserSearchResults([]);
      setShowUserDropdown(false);
      return;
    }
    userSearchTimeout.current = setTimeout(async () => {
      try {
        const res = await apiFetch(
          `/api/users/search?query=${encodeURIComponent(query)}`
        );
        if (res.ok) {
          const data = await res.json();
          if (!stillWanted()) return; // the words changed, or somebody was chosen
          const list = Array.isArray(data) ? data : data.users ?? [];
          setUserSearchResults(list.map(normalizeUser));
          setShowUserDropdown(true);
        }
      } catch {
        // silently fail
      }
    }, 300);
  }

  function selectUser(u: UserResult) {
    latestSearch();
    setComposeToUser(u);
    setComposeTo(u.name + " <" + u.internal_email + ">");
    setUserSearchResults([]);
    setShowUserDropdown(false);
  }

  // There is no PATCH /messages/:id/read. GET /messages/:id marks the
  // message read for its recipient and returns the full body (list rows
  // only carry a 120-char preview).
  async function markRead(msg: Message) {
    try {
      const res = await apiFetch(`/api/messages/${msg.id}`);
      if (!res.ok) return;
      const full = normalizeMessage(await res.json());
      setSelectedMessage((cur) => (cur?.id === msg.id ? { ...cur, ...full, read: true } : cur));
      setMessages((prev) =>
        prev.map((m) => (m.id === msg.id ? { ...m, read: true } : m))
      );
      if (!msg.read) announceNotificationsChanged();
    } catch {
      /* keep the preview */
    }
  }

  // One named in the address (the bell, a notification, an e-mail): opened,
  // then dropped from the address so the same one can be opened again.
  // With ?school= the app may still be moving to that school (SchoolFromLink):
  // it is asked for there, once the parameter is gone.
  const asks = new URLSearchParams(useSearch());
  const wanted = asks.has("school") && !isHelping() ? null : asks.get("id");
  useEffect(() => {
    if (!userId || !wanted) return;
    navigate("/messages", { replace: true });
    const asked = ++openAsked.current;
    void (async () => {
      const res = await apiFetch(`/api/messages/${encodeURIComponent(wanted)}`).catch(() => null);
      if (asked !== openAsked.current) return;
      if (!res?.ok) {
        toast.error(res && res.status < 500 ? t("common.errors.notFound") : t("common.loadFailed"));
        return;
      }
      setSelectedMessage({ ...normalizeMessage(await res.json()), read: true });
      setPanelState("detail");
      setMessages((prev) => prev.map((m) => (m.id === wanted ? { ...m, read: true } : m)));
      announceNotificationsChanged();
    })();
  }, [userId, wanted]);

  function openMessage(msg: Message) {
    openAsked.current++;
    setSelectedMessage(msg);
    setPanelState("detail");
    markRead(msg);
  }

  const unreadCount = messages.filter(
    (m) => !m.read && folder === "inbox"
  ).length;

  const displayMessages =
    folder === "inbox" || folder === "sent"
      ? messages
      : messages;

  return (
    <div className="flex h-[100dvh] flex-col">
    {/* The school (and the account), as at the top of every page. */}
    <SchoolTopBar title={t("nav.messages")} />
    <h1 className="sr-only">{t("nav.messages")}</h1>
    <main
      style={{
        display: "flex",
        flexDirection: isMobile ? "column" : "row",
        // The rest of the dynamic viewport under the top bar (100vh
        // overshoots behind mobile browser toolbars).
        flex: 1,
        minHeight: 0,
        fontFamily: "inherit",
        background: "hsl(var(--muted) / 0.6)",
        overflow: isMobile ? "auto" : "hidden",
      }}
    >
      {/* LEFT SIDEBAR — hidden on mobile once a message/compose panel is open,
          so that panel gets the full screen instead of being squeezed into
          whatever space is left after two fixed-width desktop columns. */}
      {(!isMobile || panelState === "empty") && (
      <div
        style={{
          width: isMobile ? "100%" : 200,
          background: "hsl(var(--card))",
          borderRight: isMobile ? "none" : "1px solid hsl(var(--border))",
          borderBottom: isMobile ? "1px solid hsl(var(--border))" : "none",
          display: "flex",
          // Phones: one compact row (Compose + folder pills) instead of a
          // stacked sidebar that pushed the inbox half a screen down.
          flexDirection: isMobile ? "row" : "column",
          alignItems: isMobile ? "center" : undefined,
          overflowX: isMobile ? "auto" : undefined,
          padding: isMobile ? "10px 12px calc(10px)" : "16px 8px",
          paddingTop: isMobile ? "max(10px, env(safe-area-inset-top))" : undefined,
          gap: isMobile ? 6 : 4,
          flexShrink: 0,
        }}
      >
        {/* Way back to the dashboard: this page has no app header, so on a
            phone there was no way out except the browser's back button. */}
        <Link
          href={dashboardPathForRole(user?.role)}
          aria-label={t("chat.chrome.goToDashboard")}
          title={t("chat.chrome.goToDashboard")}
          className={isMobile
            ? "flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            : "mb-2 flex min-h-9 items-center gap-2 rounded-lg px-3 text-sm text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"}
        >
          <Home size={16} aria-hidden="true" />
          {!isMobile && <span>{t("chat.chrome.goToDashboard")}</span>}
        </Link>
        {maySend && (
          <Button
            onClick={() => openCompose()}
            aria-label={t("messages.composeAria")}
            style={{
              width: isMobile ? 40 : "100%",
              minHeight: isMobile ? 40 : undefined,
              padding: isMobile ? 0 : undefined,
              flexShrink: 0,
              marginBottom: isMobile ? 0 : 12,
              marginRight: isMobile ? 4 : 0,
              background: "hsl(var(--primary))",
              color: "hsl(var(--primary-foreground))",
              fontWeight: 600,
              borderRadius: 8,
              display: "flex",
              alignItems: "center",
              gap: 6,
              justifyContent: "center",
            }}
          >
            <Edit size={16} />
            {!isMobile && t("messages.compose")}
          </Button>
        )}

        {/* Folder: Inbox */}
        <button
          onClick={() => {
            setFolder("inbox");
            setPanelState("empty");
            setSelectedMessage(null);
          }}
          style={{
            display: "flex",
            alignItems: "center",
            gap: 8,
            padding: "8px 12px",
            borderRadius: 8,
            border: "none",
            background: folder === "inbox" ? "hsl(var(--primary) / 0.1)" : "transparent",
            color: folder === "inbox" ? "hsl(var(--primary))" : "hsl(var(--foreground) / 0.85)",
            fontWeight: folder === "inbox" ? 700 : 400,
            cursor: "pointer",
            width: isMobile ? "auto" : "100%",
            minHeight: isMobile ? 40 : undefined,
            flexShrink: 0,
            ...(isMobile ? { borderRadius: 999, padding: "8px 12px" } : {}),
            textAlign: "left",
            fontSize: 14,
          }}
        >
          <Inbox size={16} />
          <span style={{ flex: isMobile ? undefined : 1 }}>{t("messages.inbox")}</span>
          {unreadCount > 0 && (
            <span
              style={{
                background: "hsl(var(--gold))",
                color: "hsl(var(--gold-foreground))",
                borderRadius: "50%",
                width: 20,
                height: 20,
                fontSize: 11,
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                fontWeight: 700,
              }}
            >
              {unreadCount > 99 ? "99+" : unreadCount}
            </span>
          )}
        </button>

        {/* Folder: Sent */}
        <button
          onClick={() => {
            setFolder("sent");
            setPanelState("empty");
            setSelectedMessage(null);
          }}
          style={{
            display: "flex",
            alignItems: "center",
            gap: 8,
            padding: "8px 12px",
            borderRadius: 8,
            border: "none",
            background: folder === "sent" ? "hsl(var(--primary) / 0.1)" : "transparent",
            color: folder === "sent" ? "hsl(var(--primary))" : "hsl(var(--foreground) / 0.85)",
            fontWeight: folder === "sent" ? 700 : 400,
            cursor: "pointer",
            width: isMobile ? "auto" : "100%",
            minHeight: isMobile ? 40 : undefined,
            flexShrink: 0,
            ...(isMobile ? { borderRadius: 999, padding: "8px 12px" } : {}),
            textAlign: "left",
            fontSize: 14,
          }}
        >
          <Send size={16} />
          {t("messages.sentFolder")}
        </button>

        {/* Folder: Search */}
        <button
          onClick={() => {
            setFolder("search");
            setPanelState("empty");
            setSelectedMessage(null);
          }}
          style={{
            display: "flex",
            alignItems: "center",
            gap: 8,
            padding: "8px 12px",
            borderRadius: 8,
            border: "none",
            background: folder === "search" ? "hsl(var(--primary) / 0.1)" : "transparent",
            color: folder === "search" ? "hsl(var(--primary))" : "hsl(var(--foreground) / 0.85)",
            fontWeight: folder === "search" ? 700 : 400,
            cursor: "pointer",
            width: isMobile ? "auto" : "100%",
            minHeight: isMobile ? 40 : undefined,
            flexShrink: 0,
            ...(isMobile ? { borderRadius: 999, padding: "8px 12px" } : {}),
            textAlign: "left",
            fontSize: 14,
          }}
        >
          <Search size={16} />
          {t("messages.search")}
        </button>

        {/* Recent contacts */}
        {maySend && !isMobile && recentContacts.length > 0 && (
          <div style={{ marginTop: 16 }}>
            <p
              style={{
                fontSize: 11,
                color: "hsl(var(--muted-foreground))",
                fontWeight: 600,
                textTransform: "uppercase",
                letterSpacing: "0.08em",
                padding: "0 12px",
                marginBottom: 6,
              }}
            >
              {t("messages.recent")}
            </p>
            {recentContacts.map((c) => (
              <button
                key={c.id}
                onClick={() => openCompose(undefined, c)}
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 8,
                  padding: "6px 12px",
                  borderRadius: 8,
                  border: "none",
                  background: "transparent",
                  cursor: "pointer",
                  width: "100%",
                  textAlign: "left",
                  fontSize: 13,
                  color: "hsl(var(--foreground) / 0.85)",
                }}
              >
                <AvatarCircle name={c.name} size={24} />
                <span
                  style={{
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                  }}
                >
                  {c.name}
                </span>
              </button>
            ))}
          </div>
        )}
      </div>
      )}

      {/* CENTER MESSAGE LIST — same mobile rule as the sidebar above. */}
      {(!isMobile || panelState === "empty") && (
      <div
        style={{
          width: isMobile ? "100%" : 360,
          background: "hsl(var(--card))",
          borderRight: isMobile ? "none" : "1px solid hsl(var(--border))",
          display: "flex",
          flexDirection: "column",
          flexShrink: 0,
          overflow: "hidden",
        }}
      >
        {/* Search bar for search folder */}
        {folder === "search" && (
          <div
            style={{
              padding: "12px",
              borderBottom: "1px solid hsl(var(--border))",
              display: "flex",
              gap: 8,
            }}
          >
            <Input
              placeholder={t("messages.searchPlaceholder")}
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && searchMessages()}
              style={{ flex: 1 }}
            />
            <Button onClick={searchMessages} size="sm">
              <Search size={14} />
            </Button>
          </div>
        )}

        {/* List header */}
        <div
          style={{
            padding: "12px 16px",
            borderBottom: "1px solid hsl(var(--border))",
            fontWeight: 600,
            fontSize: 15,
            color: "hsl(var(--foreground))",
          }}
        >
          {folder === "inbox"
            ? t("messages.inbox")
            : folder === "sent"
            ? t("messages.sentFolder")
            : t("messages.searchResults")}
        </div>

        {/* Messages */}
        <div style={{ flex: 1, overflowY: "auto" }}>
          {loading ? (
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                height: 120,
                color: "hsl(var(--muted-foreground))",
                fontSize: 14,
              }}
            >
              {t("common.loading")}
            </div>
          ) : failed ? (
            <LoadFailed onRetry={() => void (failed === "search" ? searchMessages() : fetchMessages())} />
          ) : displayMessages.length === 0 ? (
            <div
              style={{
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                justifyContent: "center",
                height: 200,
                color: "hsl(var(--muted-foreground))",
                gap: 8,
              }}
            >
              <Inbox size={40} strokeWidth={1} />
              <p style={{ fontSize: 14 }}>{t("messages.empty")}</p>
            </div>
          ) : (
            displayMessages.map((msg) => {
              const isUnread = !msg.read && folder === "inbox";
              const isSelected = selectedMessage?.id === msg.id;
              const displayName =
                folder === "sent"
                  ? msg.to_name ?? msg.to_user_id
                  : msg.from_name ?? msg.from_user_id;
              return (
                <button
                  key={msg.id}
                  onClick={() => openMessage(msg)}
                  style={{
                    display: "flex",
                    alignItems: "flex-start",
                    gap: 10,
                    padding: isMobile ? "14px 16px" : "12px 16px",
                    minHeight: 64,
                    background: isSelected
                      ? "hsl(var(--primary) / 0.1)"
                      : isUnread
                      ? "hsl(var(--primary) / 0.04)"
                      : "hsl(var(--card))",
                    border: "none",
                    borderBottom: "1px solid hsl(var(--border))",
                    cursor: "pointer",
                    width: "100%",
                    textAlign: "left",
                    transition: "background 0.1s",
                  }}
                  onMouseEnter={(e) => {
                    if (!isSelected)
                      (e.currentTarget as HTMLElement).style.background =
                        "hsl(var(--muted) / 0.6)";
                  }}
                  onMouseLeave={(e) => {
                    if (!isSelected)
                      (e.currentTarget as HTMLElement).style.background =
                        isUnread ? "hsl(var(--primary) / 0.04)" : "hsl(var(--card))";
                  }}
                >
                  <AvatarCircle name={displayName} />
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "center",
                        marginBottom: 2,
                      }}
                    >
                      <span
                        style={{
                          fontWeight: isUnread ? 700 : 500,
                          fontSize: 14,
                          color: "hsl(var(--foreground))",
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                          flex: 1,
                          minWidth: 0,
                          marginRight: 8,
                        }}
                      >
                        {displayName}
                      </span>
                      <span style={{ fontSize: 11, color: "hsl(var(--muted-foreground))", flexShrink: 0 }}>
                        {formatDate(msg.created_at)}
                      </span>
                    </div>
                    <div
                      style={{
                        fontSize: 13,
                        fontWeight: isUnread ? 600 : 400,
                        color: "hsl(var(--foreground) / 0.85)",
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                        marginBottom: 2,
                      }}
                    >
                      {msg.subject}
                    </div>
                    <div
                      style={{
                        fontSize: 12,
                        color: "hsl(var(--muted-foreground))",
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                      }}
                    >
                      {msg.body}
                    </div>
                  </div>
                  {isUnread && (
                    <div
                      style={{
                        width: 8,
                        height: 8,
                        borderRadius: "50%",
                        background: "hsl(var(--gold))",
                        flexShrink: 0,
                        marginTop: 6,
                      }}
                    />
                  )}
                </button>
              );
            })
          )}
          {more && !loading && !failed && folder !== "search" && (
            <div style={{ padding: 12, textAlign: "center" }}>
              <Button variant="outline" size="sm" disabled={loadingMore} onClick={() => void loadOlder()}>
                {loadingMore ? t("common.loading") : t("chat.list.loadOlder")}
              </Button>
            </div>
          )}
        </div>
      </div>
      )}

      {/* RIGHT PANEL — on mobile only rendered once a message is open or
          compose is active, so it gets the full screen; the "select a
          message" placeholder below is desktop-only (the mobile empty
          state is just the list itself, above). */}
      {(!isMobile || panelState !== "empty") && (
      <div style={{ flex: 1, display: "flex", flexDirection: "column", overflow: "hidden", width: isMobile ? "100%" : undefined }}>
        {panelState === "empty" && (
          <div
            style={{
              flex: 1,
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              justifyContent: "center",
              color: "hsl(var(--muted-foreground))",
              gap: 12,
            }}
          >
            <Inbox size={56} strokeWidth={1} />
            <p style={{ fontSize: 16, fontWeight: 500 }}>
              {t("messages.selectToRead")}
            </p>
            {maySend && (
              <p style={{ fontSize: 13 }}>
                {tRich("messages.orCompose", {
                  link: (
                  <button
                    onClick={() => openCompose()}
                    style={{
                      color: "hsl(var(--primary))",
                      background: "none",
                      border: "none",
                      cursor: "pointer",
                      fontWeight: 600,
                      fontSize: 13,
                      padding: 0,
                    }}
                  >
                    {t("messages.composeNew")}
                  </button>
                  ),
                })}
              </p>
            )}
          </div>
        )}

        {panelState === "detail" && selectedMessage && (
          <div
            style={{
              flex: 1,
              overflowY: "auto",
              padding: isMobile ? "12px 16px calc(24px + env(safe-area-inset-bottom))" : "32px 40px",
              background: "hsl(var(--card))",
            }}
          >
            {isMobile && (
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 12, gap: 8 }}>
                <Button
                  variant="ghost"
                  onClick={() => {
                    setPanelState("empty");
                    setSelectedMessage(null);
                  }}
                  style={{ minHeight: 40, paddingLeft: 8, display: "flex", alignItems: "center", gap: 6 }}
                >
                  <ArrowLeft size={18} />
                  {folder === "sent" ? t("messages.sentFolder") : folder === "search" ? t("messages.results") : t("messages.inbox")}
                </Button>
                {maySend && (
                  <Button
                    variant="outline"
                    onClick={() => openCompose(selectedMessage)}
                    style={{ minHeight: 40, display: "flex", alignItems: "center", gap: 6 }}
                  >
                    <Reply size={16} />
                    {t("messages.reply")}
                  </Button>
                )}
              </div>
            )}
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "flex-start",
                marginBottom: isMobile ? 16 : 24,
              }}
            >
              <h2
                style={{
                  fontSize: isMobile ? 20 : 22,
                  fontWeight: 700,
                  color: "hsl(var(--foreground))",
                  lineHeight: 1.3,
                  flex: 1,
                  marginRight: isMobile ? 0 : 16,
                  overflowWrap: "anywhere",
                }}
              >
                {selectedMessage.subject}
              </h2>
              <div style={{ display: isMobile ? "none" : "flex", gap: 8 }}>
                {maySend && (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => openCompose(selectedMessage)}
                    style={{ display: "flex", alignItems: "center", gap: 6 }}
                  >
                    <Reply size={14} />
                    {t("messages.reply")}
                  </Button>
                )}
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    setPanelState("empty");
                    setSelectedMessage(null);
                  }}
                >
                  <ArrowLeft size={14} />
                </Button>
              </div>
            </div>

            <div
              style={{
                background: "hsl(var(--muted) / 0.6)",
                borderRadius: 10,
                padding: isMobile ? "12px 14px" : "16px 20px",
                marginBottom: 24,
                fontSize: 14,
                overflowWrap: "anywhere",
                color: "hsl(var(--foreground) / 0.85)",
                lineHeight: 1.7,
              }}
            >
              <div style={{ display: "flex", gap: 8, marginBottom: 6 }}>
                <span style={{ color: "hsl(var(--muted-foreground))", minWidth: 44, flexShrink: 0 }}>{t("messages.from")}</span>
                <span style={{ fontWeight: 500 }}>
                  {selectedMessage.from_name ?? selectedMessage.from_user_id}
                  {selectedMessage.from_email
                    ? ` <${selectedMessage.from_email}>`
                    : ""}
                </span>
              </div>
              <div style={{ display: "flex", gap: 8, marginBottom: 6 }}>
                <span style={{ color: "hsl(var(--muted-foreground))", minWidth: 44, flexShrink: 0 }}>{t("messages.to")}</span>
                <span style={{ fontWeight: 500 }}>
                  {selectedMessage.to_name ?? selectedMessage.to_user_id}
                  {selectedMessage.to_email
                    ? ` <${selectedMessage.to_email}>`
                    : ""}
                </span>
              </div>
              <div style={{ display: "flex", gap: 8 }}>
                <span style={{ color: "hsl(var(--muted-foreground))", minWidth: 44, flexShrink: 0 }}>{t("messages.date")}</span>
                <span>
                  {formatDateTime(selectedMessage.created_at)}
                </span>
              </div>
            </div>

            <div
              style={{
                fontSize: isMobile ? 16 : 15,
                color: "hsl(var(--foreground))",
                lineHeight: 1.75,
                whiteSpace: "pre-wrap",
                overflowWrap: "anywhere",
                maxWidth: "70ch",
              }}
            >
              {selectedMessage.body}
            </div>
          </div>
        )}

        {panelState === "compose" && (
          <div
            style={{
              flex: 1,
              overflowY: "auto",
              padding: isMobile ? "12px 16px calc(24px + env(safe-area-inset-bottom))" : "32px 40px",
              background: "hsl(var(--card))",
            }}
          >
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                marginBottom: isMobile ? 16 : 24,
              }}
            >
              <h2
                style={{ fontSize: 20, fontWeight: 700, color: "hsl(var(--foreground))" }}
              >
                {replyContext ? t("messages.reply") : t("messages.newMessage")}
              </h2>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  setPanelState(selectedMessage ? "detail" : "empty");
                  setReplyContext(null);
                }}
              >
                <ArrowLeft size={14} />
                {t("common.cancel")}
              </Button>
            </div>

            {replyContext && (
              <div
                style={{
                  background: "hsl(var(--muted) / 0.6)",
                  borderLeft: "3px solid hsl(var(--primary))",
                  padding: "10px 16px",
                  marginBottom: 20,
                  borderRadius: "0 6px 6px 0",
                  fontSize: 13,
                  color: "hsl(var(--muted-foreground))",
                }}
              >
                <p style={{ fontWeight: 600, color: "hsl(var(--foreground) / 0.85)", marginBottom: 2 }}>
                  {t("messages.replyingTo", { subject: replyContext.subject })}
                </p>
                <p>
                  {t("messages.from")}{" "}
                  {replyContext.from_name ?? replyContext.from_user_id}
                </p>
              </div>
            )}

            <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
              {/* To field */}
              <div style={{ position: "relative" }} ref={dropdownRef}>
                <label
                  style={{
                    fontSize: 13,
                    fontWeight: 500,
                    color: "hsl(var(--foreground) / 0.85)",
                    display: "block",
                    marginBottom: 6,
                  }}
                >
                  {t("messages.toLabel")}
                </label>
                <Input aria-label={t("messages.toLabel")}
                  placeholder={t("messages.searchPeople")}
                  value={composeTo}
                  onChange={(e) => handleUserSearch(e.target.value)}
                  onFocus={() => {
                    if (userSearchResults.length > 0)
                      setShowUserDropdown(true);
                  }}
                  onBlur={() =>
                    setTimeout(() => setShowUserDropdown(false), 150)
                  }
                />
                {showUserDropdown && userSearchResults.length > 0 && (
                  <div
                    style={{
                      position: "absolute",
                      top: "100%",
                      left: 0,
                      right: 0,
                      background: "hsl(var(--card))",
                      border: "1px solid hsl(var(--border))",
                      borderRadius: 8,
                      boxShadow: "0 4px 16px rgba(0,0,0,0.1)",
                      zIndex: 100,
                      marginTop: 4,
                      maxHeight: 200,
                      overflowY: "auto",
                    }}
                  >
                    {userSearchResults.map((u) => (
                      <button
                        key={u.id}
                        onMouseDown={() => selectUser(u)}
                        style={{
                          display: "flex",
                          alignItems: "center",
                          gap: 10,
                          padding: "10px 14px",
                          background: "transparent",
                          border: "none",
                          width: "100%",
                          textAlign: "left",
                          cursor: "pointer",
                          fontSize: 14,
                          color: "hsl(var(--foreground))",
                        }}
                        onMouseEnter={(e) => {
                          (e.currentTarget as HTMLElement).style.background =
                            "hsl(var(--muted) / 0.6)";
                        }}
                        onMouseLeave={(e) => {
                          (e.currentTarget as HTMLElement).style.background =
                            "transparent";
                        }}
                      >
                        <AvatarCircle name={u.name} size={28} />
                        <div>
                          <div style={{ fontWeight: 500 }}>{u.name}</div>
                          <div style={{ fontSize: 12, color: "hsl(var(--muted-foreground))" }}>
                            {u.place ?? u.internal_email}
                          </div>
                        </div>
                      </button>
                    ))}
                  </div>
                )}
                {composeToUser && (
                  <div
                    style={{
                      marginTop: 6,
                      display: "inline-flex",
                      alignItems: "center",
                      gap: 6,
                      background: "hsl(var(--primary) / 0.1)",
                      borderRadius: 20,
                      padding: "4px 10px",
                      fontSize: 13,
                      color: "hsl(var(--primary))",
                      fontWeight: 500,
                    }}
                  >
                    <AvatarCircle name={composeToUser.name} size={20} />
                    {composeToUser.name}
                    <button
                      aria-label={t("messages.removeRecipient")}
                      onClick={() => {
                        setComposeToUser(null);
                        setComposeTo("");
                      }}
                      style={{
                        background: "none",
                        border: "none",
                        cursor: "pointer",
                        color: "hsl(var(--primary))",
                        padding: 0,
                        lineHeight: 1,
                        fontSize: 16,
                      }}
                    >
                      ×
                    </button>
                  </div>
                )}
              </div>

              {/* Subject */}
              <div>
                <label
                  style={{
                    fontSize: 13,
                    fontWeight: 500,
                    color: "hsl(var(--foreground) / 0.85)",
                    display: "block",
                    marginBottom: 6,
                  }}
                >
                  {t("messages.subject")}
                </label>
                <Input aria-label={t("messages.subject")}
                  placeholder={t("messages.subject")}
                  value={composeSubject}
                  onChange={(e) => setComposeSubject(e.target.value)}
                />
              </div>

              {/* Body */}
              <div>
                <label
                  style={{
                    fontSize: 13,
                    fontWeight: 500,
                    color: "hsl(var(--foreground) / 0.85)",
                    display: "block",
                    marginBottom: 6,
                  }}
                >
                  {t("messages.message")}
                </label>
                <Textarea aria-label={t("messages.message")}
                  placeholder={t("messages.writePlaceholder")}
                  value={composeBody}
                  onChange={(e) => setComposeBody(e.target.value)}
                  style={{ minHeight: isMobile ? 160 : 200, resize: "vertical", fontSize: isMobile ? 16 : undefined }}
                />
              </div>

              {/* Actions */}
              <div style={{ display: "flex", gap: 10 }}>
                <Button
                  onClick={handleSend}
                  disabled={sending}
                  style={{
                    flex: isMobile ? 1 : undefined,
                    minHeight: isMobile ? 44 : undefined,
                    justifyContent: "center",
                    background: "hsl(var(--primary))",
                    color: "hsl(var(--primary-foreground))",
                    fontWeight: 600,
                    display: "flex",
                    alignItems: "center",
                    gap: 6,
                  }}
                >
                  <Send size={15} />
                  {sending ? t("messages.sending") : t("common.send")}
                </Button>
                <Button
                  variant="outline"
                  onClick={() => {
                    setPanelState(selectedMessage ? "detail" : "empty");
                    setReplyContext(null);
                  }}
                >
                  {t("common.cancel")}
                </Button>
              </div>
            </div>
          </div>
        )}
      </div>
      )}
    </main>
    </div>
  );
}
