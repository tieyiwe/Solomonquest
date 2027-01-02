import { HelpCircle } from "lucide-react";
import { t } from "@/i18n";

// ─── Floating help button ─────────────────────────────────────────────────────
// Separate from HelpCenter so the always-visible button doesn't pull the
// help articles (≈35 KB) into every page; HelpCenter loads on first open.

interface HelpButtonProps {
  onClick: () => void;
  /** The page has the 16rem sidebar: sit to its right, not on its Sign Out row. */
  besideSidebar?: boolean;
}

export function HelpButton({ onClick, besideSidebar = false }: HelpButtonProps) {
  return (
    <button
      onClick={onClick}
      aria-label={t("help.drawer.open")}
      data-testid="help-button"
      className={`fixed bottom-6 ${besideSidebar ? "left-[17.5rem]" : "left-6"} z-40 h-10 w-10 rounded-full bg-primary text-primary-foreground shadow-lg hover:shadow-xl hover:scale-105 active:scale-95 transition-all duration-200 hidden md:flex items-center justify-center print:hidden`}
    >
      <HelpCircle className="h-4 w-4" />
    </button>
  );
}
