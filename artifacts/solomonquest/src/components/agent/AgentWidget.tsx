import { useCallback, useEffect, useRef, useState, Fragment } from "react";
import { createPortal } from "react-dom";
import { announceDockPanel, DOCK_PANEL_CLASS, useDockPanelSync, useDockPanelKeyboard } from "@/components/layout/dockEvents";
import { useLocation } from "wouter";
import { useAuth } from "@/contexts/AuthContext";
import { supabase } from "@/lib/supabase";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { toast } from "sonner";
import { Sparkles, X, Send, Loader2, Check, XCircle } from "lucide-react";
import { hasKey, t } from "@/i18n";
import { formatDateTime } from "@/i18n/format";

interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
}

interface PendingAction {
  name: string;
  input: Record<string, unknown>;
  /** The course it is for, when it is for one. */
  courseTitle?: string | null;
}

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

function targetPlural(role: string | undefined): string {
  if (!role) return t("assistant.action.recipients");
  const key = `assistant.targets.${role}`;
  return hasKey(key) ? t(key) : `${role}s`;
}

function actionLabel(action: PendingAction): string {
  if (action.name === "create_reminder") {
    const input = action.input as { message?: string; target_role?: string; send_at?: string };
    return t("assistant.action.reminder", { target: targetPlural(input.target_role), message: input.message ?? "" });
  }
  if (action.name === "create_announcement") {
    const input = action.input as { title?: string; content?: string };
    return [t("assistant.action.announcement", { title: input.title ?? "" }), input.content].filter(Boolean).join("\n");
  }
  if (action.name === "send_broadcast") {
    const input = action.input as { target_role?: string; method?: string; subject?: string; message?: string };
    const via = input.method === "email" ? t("assistant.action.viaEmail") : t("assistant.action.viaChat");
    return t("assistant.action.broadcast", { via, target: targetPlural(input.target_role), subject: input.subject ?? "", message: input.message ?? "" });
  }
  if (action.name === "post_forum_note") {
    const input = action.input as { title?: string; content?: string };
    return t("assistant.action.forumNote", { title: input.title ?? "", content: input.content ?? "" });
  }
  return t("assistant.action.generic", { name: action.name });
}

// A small, dependency-free renderer for the light markdown Claude tends to
// produce (bold, inline code, bullet/numbered lists, paragraphs) — full
// react-markdown is overkill for replies that are meant to stay to 1-3
// sentences, and this keeps the bundle untouched.
function renderInline(text: string, keyPrefix: string) {
  const parts = text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g).filter(Boolean);
  return parts.map((part, i) => {
    if (part.startsWith("**") && part.endsWith("**")) {
      return (
        <strong key={`${keyPrefix}-${i}`} className="font-semibold">
          {part.slice(2, -2)}
        </strong>
      );
    }
    if (part.startsWith("`") && part.endsWith("`")) {
      return (
        <code key={`${keyPrefix}-${i}`} className="px-1 py-0.5 rounded bg-black/[0.06] font-mono text-[0.85em]">
          {part.slice(1, -1)}
        </code>
      );
    }
    return <Fragment key={`${keyPrefix}-${i}`}>{part}</Fragment>;
  });
}

function MarkdownLite({ content }: { content: string }) {
  const lines = content.split("\n");
  const blocks: React.ReactNode[] = [];
  let listBuffer: string[] = [];
  let listOrdered = false;

  const flushList = (key: string) => {
    if (listBuffer.length === 0) return;
    const Tag = listOrdered ? "ol" : "ul";
    blocks.push(
      <Tag key={key} className={`ml-4 space-y-0.5 ${listOrdered ? "list-decimal" : "list-disc"}`}>
        {listBuffer.map((item, i) => (
          <li key={i}>{renderInline(item, `${key}-li-${i}`)}</li>
        ))}
      </Tag>
    );
    listBuffer = [];
  };

  lines.forEach((line, i) => {
    const bulletMatch = line.match(/^\s*[-•]\s+(.*)/);
    const numberedMatch = line.match(/^\s*\d+[.)]\s+(.*)/);
    if (bulletMatch) {
      if (listOrdered) flushList(`block-${i}`);
      listOrdered = false;
      listBuffer.push(bulletMatch[1]);
      return;
    }
    if (numberedMatch) {
      if (!listOrdered) flushList(`block-${i}`);
      listOrdered = true;
      listBuffer.push(numberedMatch[1]);
      return;
    }
    flushList(`block-${i}`);
    if (line.trim() === "") {
      return;
    }
    blocks.push(<p key={`block-${i}`}>{renderInline(line, `block-${i}`)}</p>);
  });
  flushList("block-final");

  return <div className="space-y-1.5 leading-relaxed">{blocks}</div>;
}

function AgentAvatar() {
  return (
    <div className="h-6 w-6 rounded-full bg-brand flex items-center justify-center shrink-0 shadow-sm">
      <Sparkles className="h-3 w-3 text-white" />
    </div>
  );
}

/** The assistant: a button in the floating dock and a chat panel above it. */
export function AgentWidget({ variant = "header" }: { variant?: "header" | "dock" } = {}) {
  const { user } = useAuth();
  const [, setLocation] = useLocation();
  const [open, setOpen] = useState(false);
  const [agentName, setAgentName] = useState("Solomon");
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);
  const [pendingAction, setPendingAction] = useState<PendingAction | null>(null);
  const [actionLoading, setActionLoading] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const closePanel = useCallback(() => setOpen(false), []);
  const panelId = `assistant-${variant}`;
  useDockPanelSync(panelId, closePanel);
  const panel = useDockPanelKeyboard(open, closePanel);

  const canUseAgent =
    user?.role === "admin" || user?.role === "super_admin" || user?.role === "teacher" || user?.role === "staff";

  useEffect(() => {
    if (!open || !canUseAgent) return;
    authedFetch("/api/agent/settings")
      .then((r) => r.json())
      .then((data) => { if (data.name) setAgentName(data.name); })
      .catch(() => {});
    authedFetch("/api/agent/conversations")
      .then((r) => r.json())
      .then((data) => {
        if (data.messages) {
          setMessages(data.messages.map((m: any) => ({ id: m.id ?? crypto.randomUUID(), role: m.role, content: m.content })));
        }
      })
      .catch(() => {});
  }, [open, canUseAgent]);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: "smooth" });
  }, [messages, pendingAction]);

  if (!canUseAgent) return null;

  const handleSend = async () => {
    const text = input.trim();
    if (!text || loading) return;
    setInput("");
    setPendingAction(null);
    const asked = crypto.randomUUID();
    setMessages((prev) => [...prev, { id: asked, role: "user", content: text }]);
    setLoading(true);
    try {
      const res = await authedFetch("/api/agent/chat", {
        method: "POST",
        // Their time zone: "tomorrow at five" is five where they are.
        body: JSON.stringify({ message: text, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || t("assistant.requestFailed"));

      if (data.message) {
        setMessages((prev) => [...prev, { id: crypto.randomUUID(), role: "assistant", content: data.message }]);
      }
      if (data.type === "tool_use" && data.tool) {
        setPendingAction({ name: data.tool.name, input: data.tool.input, courseTitle: data.tool.courseTitle });
      }
      if (data.type === "navigate" && data.path) {
        setOpen(false);
        setLocation(data.path);
      }
    } catch (err: any) {
      // Not answered: the question goes back into the box, to be sent again.
      setMessages((prev) => prev.filter((m) => m.id !== asked));
      setInput((now) => now || text);
      toast.error(err.message || t("assistant.somethingWrong"));
    } finally {
      setLoading(false);
    }
  };

  const handleConfirmAction = async () => {
    if (!pendingAction) return;
    setActionLoading(true);
    try {
      const res = await authedFetch("/api/agent/execute-action", {
        method: "POST",
        body: JSON.stringify({ tool: pendingAction.name, input: pendingAction.input }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || t("assistant.actionFailed"));
      setMessages((prev) => [
        ...prev,
        { id: crypto.randomUUID(), role: "assistant", content: `✅ ${data.summary}` },
      ]);
      toast.success(data.summary);
    } catch (err: any) {
      toast.error(err.message || t("assistant.actionFailed"));
    } finally {
      setActionLoading(false);
      setPendingAction(null);
    }
  };

  return (
    <>
      {/* Dock button */}
      <button
        type="button"
        onClick={() => {
          if (!open) announceDockPanel(panelId);
          setOpen((o) => !o);
        }}
        aria-expanded={open}
        aria-haspopup="dialog"
        className={`flex items-center gap-2 rounded-full text-sm font-medium transition-colors ${
          variant === "header" ? "h-9 pl-1 pr-1 lg:pr-3" : "h-10 px-1.5"
        } ${open ? "bg-muted text-foreground" : "text-foreground hover:bg-muted"}`}
        title={t("assistant.chatWith", { name: agentName })}
        aria-label={t("assistant.chatWith", { name: agentName })}
        data-testid={`assistant-button-${variant}`}
      >
        <span className="flex h-7 w-7 items-center justify-center rounded-full bg-brand text-white">
          <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
        </span>
        {variant === "header" && <span className="hidden lg:inline">Sol</span>}
      </button>

      {/* Panel */}
      {open && createPortal(
        <div ref={panel} tabIndex={-1} role="dialog" aria-label={agentName} data-dock-panel="assistant" className={`${DOCK_PANEL_CLASS[variant]} bg-card shadow-2xl border border-border outline-none flex flex-col overflow-hidden animate-in fade-in ${variant === "header" ? "slide-in-from-top-2" : "slide-in-from-bottom-4"} duration-200 motion-reduce:animate-none`}>
          <div className="relative flex items-center justify-between px-4 py-3.5 shrink-0 bg-brand text-white overflow-hidden">
            <div className="absolute inset-0 opacity-10 bg-[radial-gradient(circle_at_20%_-20%,white,transparent_60%)]" />
            <div className="relative flex items-center gap-2.5">
              <div className="h-8 w-8 rounded-full bg-white/15 backdrop-blur flex items-center justify-center">
                <Sparkles className="h-4 w-4" />
              </div>
              <div>
                <p className="font-semibold text-sm leading-tight">{agentName}</p>
                <p className="text-[11px] text-white/70 leading-tight">{t("assistant.aiAssistant")}</p>
              </div>
            </div>
            <button onClick={closePanel} aria-label={t("assistant.close")} className="relative -mr-2 p-2.5 rounded-full opacity-80 hover:opacity-100 hover:bg-white/10 transition-opacity">
              <X className="h-4 w-4" />
            </button>
          </div>

          <div ref={scrollRef} role="log" className="flex-1 overflow-y-auto p-4 space-y-4 bg-muted/30">
            {messages.length === 0 && (
              <div className="text-center text-sm text-muted-foreground mt-8 px-4">
                <div className="h-12 w-12 mx-auto mb-3 rounded-2xl bg-primary/10 flex items-center justify-center">
                  <Sparkles className="h-6 w-6 text-primary/60" />
                </div>
                <p className="leading-relaxed">
                  {t("assistant.intro", { name: agentName })}
                </p>
              </div>
            )}
            {messages.map((m) => (
              <div
                key={m.id}
                className={`flex items-end gap-2 max-w-[88%] ${m.role === "user" ? "ml-auto flex-row-reverse" : "mr-auto"}`}
              >
                {m.role === "assistant" && <AgentAvatar />}
                <div
                  className={`rounded-2xl px-3.5 py-2.5 text-sm shadow-sm ${
                    m.role === "user"
                      ? "bg-gradient-to-br from-primary to-primary/90 text-primary-foreground rounded-br-sm"
                      : "bg-card border border-border text-foreground rounded-bl-sm"
                  }`}
                >
                  {m.role === "assistant" ? <MarkdownLite content={m.content} /> : (
                    <span className="whitespace-pre-wrap">{m.content}</span>
                  )}
                </div>
              </div>
            ))}
            {loading && (
              <div className="flex items-center gap-2 mr-auto">
                <AgentAvatar />
                <div className="rounded-2xl rounded-bl-sm bg-card border border-border px-3.5 py-2.5 shadow-sm flex items-center gap-1.5">
                  <span className="h-1.5 w-1.5 rounded-full bg-primary/50 animate-bounce [animation-delay:-0.3s]" />
                  <span className="h-1.5 w-1.5 rounded-full bg-primary/50 animate-bounce [animation-delay:-0.15s]" />
                  <span className="h-1.5 w-1.5 rounded-full bg-primary/50 animate-bounce" />
                </div>
              </div>
            )}
            {pendingAction && (
              <div className="mr-auto max-w-[92%] rounded-2xl border border-warning/30 bg-gradient-to-br from-warning/10 to-gold/5 p-3.5 text-sm shadow-sm">
                <p className="font-semibold text-warning mb-1.5 flex items-center gap-1.5">
                  <Sparkles className="h-3.5 w-3.5" />
                  {t("assistant.confirmAction")}
                </p>
                <p className="text-warning leading-relaxed whitespace-pre-line break-words">{actionLabel(pendingAction)}</p>
                {/* Nothing is confirmed unseen: which course, and when. */}
                {pendingAction.courseTitle && <p className="text-warning" data-testid="action-course">{t("assistant.action.course", { course: pendingAction.courseTitle })}</p>}
                {typeof pendingAction.input.send_at === "string" && !isNaN(Date.parse(pendingAction.input.send_at)) && (
                  <p className="text-warning" data-testid="action-when">{t("assistant.action.when", { when: formatDateTime(pendingAction.input.send_at) })}</p>
                )}
                <div className="mb-3" />
                <div className="flex gap-2">
                  <Button size="sm" onClick={handleConfirmAction} disabled={actionLoading} className="shadow-sm">
                    {actionLoading ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <Check className="mr-1.5 h-3.5 w-3.5" />}
                    {t("common.confirm")}
                  </Button>
                  <Button size="sm" variant="outline" onClick={() => setPendingAction(null)} disabled={actionLoading} className="bg-white/60">
                    <XCircle className="mr-1.5 h-3.5 w-3.5" />
                    {t("common.cancel")}
                  </Button>
                </div>
              </div>
            )}
          </div>

          <div className="p-3 border-t border-black/5 flex items-center gap-2 shrink-0 bg-card">
            <Input
              data-not-kept=""
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && handleSend()}
              placeholder={t("assistant.placeholder", { name: agentName })}
              aria-label={t("assistant.placeholder", { name: agentName })}
              className="rounded-full border-border focus-visible:ring-primary/30"
            />
            <Button aria-label={t("common.send")}
              size="icon"
              onClick={handleSend}
              disabled={loading || !input.trim()}
              className="rounded-full shrink-0 bg-brand hover:opacity-90"
            >
              <Send className="h-4 w-4" />
            </Button>
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}
