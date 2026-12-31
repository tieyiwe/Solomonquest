import { useEffect, useState } from "react";
import { ExternalLink, Info, Video } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useKeepAwake } from "@/lib/idleLock";
import { cn } from "@/lib/utils";
import { t } from "@/i18n";

/**
 * Video calls happen on Jitsi's own page, in their own tab. meet.jit.si no
 * longer lets another site show it in a frame (jitsi.org/jaas), so every
 * call we embedded was an empty page saying "refused to connect".
 */
export const callUrl = (room: string): string => `https://meet.jit.si/${encodeURIComponent(room)}`;

/** Only straight from a tap: phones block a tab opened after waiting for the server. */
export const openCall = (room: string): void => {
  window.open(callUrl(room), "_blank", "noopener,noreferrer");
};

/** A tab with a call open doesn't lock, like the frame before; not for ever, in case it was left there. */
const LONGEST_CALL_MS = 3 * 60 * 60 * 1000;

/**
 * The way into a call: a real link, so nothing blocks it.
 * `host`: they started it, and Jitsi has them sign in before it lets anyone in.
 */
export function LiveCallPanel({ room, host, opened: already = false, onOpen, className }: { room: string; host: boolean; opened?: boolean; onOpen?: () => void; className?: string }) {
  const [opened, setOpened] = useState(already);
  useKeepAwake(opened);
  useEffect(() => {
    if (!opened) return;
    const over = setTimeout(() => setOpened(false), LONGEST_CALL_MS);
    return () => clearTimeout(over);
  }, [opened]);
  return (
    <div className={cn("flex flex-col items-center gap-4 rounded-xl border border-border bg-card p-6 text-center text-card-foreground sm:p-8", className)} data-testid="live-call">
      <div className="flex h-16 w-16 items-center justify-center rounded-full bg-primary/10">
        <Video className="h-8 w-8 text-primary" aria-hidden="true" />
      </div>
      <p className="max-w-md text-sm text-muted-foreground">{t("chat.call.ownTab")}</p>
      <Button asChild size="lg" className="gap-2">
        <a href={callUrl(room)} target="_blank" rel="noopener noreferrer" onClick={() => { setOpened(true); onOpen?.(); }} data-testid="open-call">
          <ExternalLink className="h-5 w-5" aria-hidden="true" />
          {t(opened ? "chat.call.openAgain" : "chat.call.open")}
        </a>
      </Button>
      <p className="flex max-w-md gap-2 rounded-lg bg-muted/60 p-3 text-left text-sm text-foreground">
        <Info className="mt-0.5 h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
        <span>{t(host ? "chat.call.hostHint" : "chat.call.guestHint")}</span>
      </p>
    </div>
  );
}
