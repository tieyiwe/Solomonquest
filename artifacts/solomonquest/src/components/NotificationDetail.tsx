import { School } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { t } from "@/i18n";
import { formatDateTime } from "@/i18n/format";
import { hasPage, type NotificationItem } from "@/lib/notificationsClient";

/**
 * One notification with all of its words. The bell's list went straight to the
 * notification's page, so one about the page already on screen (or about none)
 * looked as if it didn't open.
 */
export function NotificationDetail({
  item,
  showSchool,
  onClose,
  onOpen,
  onCloseAutoFocus,
}: {
  item: NotificationItem | null;
  showSchool: boolean;
  onClose: () => void;
  onOpen: (item: NotificationItem) => void;
  onCloseAutoFocus?: (e: Event) => void;
}) {
  return (
    <Dialog open={!!item} onOpenChange={(o) => { if (!o) onClose(); }}>
      {item && (
        <DialogContent data-testid="notification-detail" onCloseAutoFocus={onCloseAutoFocus}>
          <DialogHeader>
            <DialogTitle className="leading-snug break-words">{item.title || t("layout.bell.detailTitle")}</DialogTitle>
            <DialogDescription className="flex flex-wrap items-center justify-center gap-x-3 text-xs sm:justify-start">
              <span>{formatDateTime(item.created_at)}</span>
              {showSchool && item.schoolName && (
                <span className="inline-flex items-center gap-1">
                  <School className="h-3 w-3" aria-hidden />
                  {item.schoolName}
                </span>
              )}
            </DialogDescription>
          </DialogHeader>
          <p className="whitespace-pre-line break-words text-sm leading-relaxed text-foreground">
            {item.title ? item.body : item.body || item.message}
          </p>
          <DialogFooter>
            <Button variant="outline" onClick={onClose}>{t("common.close")}</Button>
            {hasPage(item) && (
              <Button onClick={() => onOpen(item)} data-testid="notification-open">{t("layout.bell.goToPage")}</Button>
            )}
          </DialogFooter>
        </DialogContent>
      )}
    </Dialog>
  );
}
