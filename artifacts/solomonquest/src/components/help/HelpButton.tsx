import { HelpCircle } from "lucide-react";
import { t } from "@/i18n";

// ─── Floating help button ─────────────────────────────────────────────────────
// Separate from HelpCenter so the always-visible button doesn't pull the
// help articles (≈35 KB) into every page; HelpCenter loads on first open.

interface HelpButtonProps {
  onClick: () => void;
}

export function HelpButton({ onClick }: HelpButtonProps) {
  return (
    <button
      onClick={onClick}
      aria-label={t("help.drawer.open")}
      className="fixed bottom-[calc(4.5rem+env(safe-area-inset-bottom,0px))] md:bottom-6 left-4 md:left-6 z-40 h-10 w-10 rounded-full bg-primary text-primary-foreground shadow-lg hover:shadow-xl hover:scale-105 active:scale-95 transition-all duration-200 flex items-center justify-center"
    >
      <HelpCircle className="h-4 w-4" />
    </button>
  );
}
