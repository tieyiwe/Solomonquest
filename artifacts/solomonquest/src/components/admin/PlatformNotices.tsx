import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ExternalLink, Megaphone, X } from "lucide-react";
import { Link } from "wouter";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/contexts/AuthContext";
import { apiJson } from "@/lib/apiClient";
import { isInsideSchool } from "@/lib/viewOnly";
import { getLocale, t } from "@/i18n";
import { formatDate } from "@/i18n/format";
import { toast } from "sonner";

/** What the platform tells the schools' owners and admins (API: routes/platform-announcements.ts). Each puts it away for themselves. */
interface Notice {
  id: string;
  title: string;
  body: string;
  /** The language it is written in, which may not be the reader's. */
  locale: string;
  link: string | null;
  createdAt: string;
  seen: boolean;
}
const LONG = 280;

export function PlatformNotices() {
  const { user } = useAuth();
  const qc = useQueryClient();
  const locale = getLocale();
  const key = ["platform-announcements", user?.id ?? "", user?.schoolId ?? "", locale];
  // Someone looking at a school from outside (console, help session) sees and marks nothing.
  const own = user?.role === "admin" && !isInsideSchool();
  // One that can't be loaded isn't worth an error on the dashboard: next time.
  const { data } = useQuery({ queryKey: key, queryFn: () => apiJson<Notice[]>(`/api/platform-announcements?locale=${locale}`), enabled: own, retry: false });
  const marked = useRef(new Set<string>());
  const list = Array.isArray(data) ? data : [];
  useEffect(() => {
    for (const n of list) {
      if (n.seen || marked.current.has(n.id)) continue;
      marked.current.add(n.id);
      void apiJson(`/api/platform-announcements/${n.id}/seen`, { method: "POST", json: {} }).catch(() => marked.current.delete(n.id));
    }
  }, [list]);
  if (!own || !list.length) return null;

  const putAway = async (id: string) => {
    const before = list;
    qc.setQueryData(key, before.filter((n) => n.id !== id));
    try {
      await apiJson(`/api/platform-announcements/${id}/seen`, { method: "POST", json: { dismissed: true } });
    } catch {
      toast.error(t("platform.notice.dismissFailed"));
      void qc.invalidateQueries({ queryKey: key });
    }
  };
  return (
    <section aria-label={t("platform.notice.label")} className="space-y-3" data-testid="platform-notices">
      {list.map((n) => (
        <NoticeCard key={n.id} n={n} foreign={n.locale !== locale} onDismiss={() => void putAway(n.id)} />
      ))}
    </section>
  );
}

function NoticeCard({ n, foreign, onDismiss }: { n: Notice; foreign: boolean; onDismiss: () => void }) {
  const [open, setOpen] = useState(false);
  const long = n.body.length > LONG || n.body.split("\n").length > 5;
  const linkClass = "inline-flex min-h-9 items-center gap-1.5 text-sm font-medium underline underline-offset-4";
  return (
    <article className="flex items-start gap-3 rounded-xl border border-primary/30 bg-primary/5 p-4" data-testid="platform-notice">
      <Megaphone className="mt-1 h-5 w-5 shrink-0 text-primary" aria-hidden="true" />
      <div className="min-w-0 flex-1">
        <p className="text-xs text-muted-foreground">
          {t("platform.notice.from")} · {formatDate(n.createdAt)}
          {foreign && ` · ${t(`platform.writtenIn.${n.locale}`)}`}
        </p>
        <div lang={n.locale}>
          <h2 className="mt-0.5 break-words text-base font-semibold text-foreground">{n.title}</h2>
          <p className={`mt-1 whitespace-pre-line break-words text-sm text-foreground/90 ${long && !open ? "line-clamp-5" : ""}`}>{n.body}</p>
        </div>
        <div className="mt-1 flex flex-wrap items-center gap-x-5">
          {long && (
            <button type="button" className={linkClass} aria-expanded={open} onClick={() => setOpen(!open)}>{t(open ? "platform.notice.less" : "platform.notice.more")}</button>
          )}
          {n.link &&
            (n.link.startsWith("/") ? (
              <Link href={n.link} className={linkClass}>{t("platform.notice.open")}</Link>
            ) : (
              <a href={n.link} target="_blank" rel="noopener noreferrer" className={linkClass}>
                {t("platform.notice.open")} <span className="text-xs font-normal text-muted-foreground">({hostOf(n.link)})</span>
                <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
              </a>
            ))}
        </div>
      </div>
      <Button type="button" variant="ghost" size="icon" className="shrink-0" onClick={onDismiss} aria-label={t("platform.notice.dismiss", { title: n.title })} title={t("platform.notice.dismissShort")}>
        <X className="h-4 w-4" aria-hidden="true" />
      </Button>
    </article>
  );
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}
