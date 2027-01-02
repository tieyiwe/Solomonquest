import { useMyFeatures } from "@/lib/roleFeatures";
import { isHelping } from "@/lib/helpSession";
import { useState, type MouseEvent } from "react";
import { useLocation } from "wouter";
import { toast } from "sonner";
import { Loader2, MessageCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { useAuth } from "@/contexts/AuthContext";
import { apiJson, ApiError } from "@/lib/apiClient";
import { isViewOnly } from "@/lib/viewOnly";
import { cn } from "@/lib/utils";
import { t } from "@/i18n";

/**
 * "Message" on a person (the Users list, the student and teacher cards, the
 * rosters and the gradebook): opens the 1:1 conversation with them, or
 * starts it, and lands in it (/chat?channel=<id>).
 *
 * Shown to admins, teachers and super admins (who can write to anyone) only, never on their own row, never for a
 * suspended account, never in a read-only "View school" tab. The API decides
 * (POST /chat/channels, type "direct"): the person must be a current member
 * of the school the caller is working in, and the school's chat switch must
 * be on; a refusal says why.
 */

const MESSAGING_ROLES = new Set(["admin", "teacher", "super_admin"]);

export interface MessageTarget {
  id: string;
  name?: string | null;
  role?: string | null;
  isSuspended?: boolean | null;
}

/** True when this viewer gets a Message button for this person. */
export function useCanMessage(target: MessageTarget | null | undefined): boolean {
  const { user } = useAuth();
  const { chat_start: mayStart } = useMyFeatures();
  if (!mayStart) return false;
  if (!target?.id || !user?.id) return false;
  if (!MESSAGING_ROLES.has(String(user.role ?? ""))) return false;
  if (target.id === user.id) return false;
  if (target.isSuspended) return false;
  if (target.role === "super_admin" || target.role === "platform_supervisor") return false;
  return !isViewOnly() && !isHelping();
}

function refusalText(err: unknown): string {
  if (err instanceof ApiError) {
    const code = (err.body as { code?: string } | undefined)?.code;
    if (code === "suspended") return t("people.messageSuspended");
    if (code === "not_in_school" || code === "no_school") return t("people.messageNotInSchool");
    if (code === "chat_unavailable") return t("people.messageNoChat");
    if (code === "self") return t("people.messageSelf");
    if (code === "view_only") return err.message;
    if (err.status === 403) return t("people.messageChatOff");
  }
  return t("people.messageFailed");
}

/** Opens (or starts) the conversation with a person and goes there. */
export function useMessagePerson() {
  const [, navigate] = useLocation();
  const [pendingId, setPendingId] = useState<string | null>(null);
  async function open(target: MessageTarget) {
    if (pendingId) return;
    setPendingId(target.id);
    try {
      const ch = await apiJson<{ id: string }>("/api/chat/channels", {
        method: "POST",
        json: { type: "direct", memberIds: [target.id], ...(target.name ? { name: target.name.slice(0, 100) } : {}) },
      });
      navigate(`/chat?channel=${encodeURIComponent(ch.id)}`);
    } catch (err) {
      toast.error(refusalText(err));
    } finally {
      setPendingId(null);
    }
  }
  return { open, pendingId };
}

/**
 * The button. `iconOnly` for tight spots (the gradebook's name column), and
 * `labelFromSm` for rows that are tight on phones only (the label shows
 * from 640px): the label is then its accessible name and tooltip.
 */
export function MessagePersonButton({
  target,
  iconOnly = false,
  labelFromSm = false,
  className,
  size = "sm",
  variant = "outline",
}: {
  target: MessageTarget;
  iconOnly?: boolean;
  labelFromSm?: boolean;
  className?: string;
  size?: "sm" | "default";
  variant?: "outline" | "ghost" | "secondary";
}) {
  const allowed = useCanMessage(target);
  const { open, pendingId } = useMessagePerson();
  if (!allowed) return null;
  const busy = pendingId === target.id;
  const label = target.name ? t("people.messageNamed", { name: target.name }) : t("people.message");
  const onClick = (e: MouseEvent) => {
    // Rows and cards open the person's details on click: this button doesn't.
    e.stopPropagation();
    e.preventDefault();
    void open(target);
  };
  return (
    <Button
      type="button"
      variant={variant}
      size={iconOnly ? "icon" : size}
      onClick={onClick}
      disabled={busy}
      aria-label={label}
      title={label}
      data-testid="message-person"
      data-person={target.id}
      className={cn(
        iconOnly ? "h-9 w-9 shrink-0 rounded-full" : labelFromSm ? "h-9 w-10 shrink-0 gap-1.5 rounded-full px-0 sm:w-auto sm:px-3" : "h-9 shrink-0 gap-1.5 rounded-full",
        className
      )}
    >
      {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <MessageCircle className="h-4 w-4" aria-hidden />}
      {!iconOnly && <span className={labelFromSm ? "hidden sm:inline" : undefined}>{t("people.message")}</span>}
    </Button>
  );
}

/** The same action as an item of a row's "⋯" menu. */
export function MessagePersonMenuItem({ target, label }: { target: MessageTarget; label?: string }) {
  const allowed = useCanMessage(target);
  const { open } = useMessagePerson();
  if (!allowed) return null;
  const text = label ?? t("people.message");
  return (
    <DropdownMenuItem onSelect={() => void open(target)} className="gap-2" data-testid="row-message-person">
      <MessageCircle className="h-4 w-4 text-muted-foreground" /> {text}
    </DropdownMenuItem>
  );
}
