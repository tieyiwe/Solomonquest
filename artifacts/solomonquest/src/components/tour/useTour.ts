import { useEffect, useState } from "react";
import { getTourKey, type UserRole } from "./tourKey";
import { useAuth } from "@/contexts/AuthContext";
import { LANGUAGE_CHOSEN_EVENT, languageChoicePending } from "@/components/onboarding/LanguageWelcome";
import { isInsideSchool } from "@/lib/viewOnly";

export function useTour(role?: UserRole | null) {
  const [showTour, setShowTour] = useState(false);
  const { user } = useAuth() as { user?: { id?: string; role?: string | null; locale?: string | null } | null };
  // New students choose their language first; the tour starts after that.
  const [langPending, setLangPending] = useState(() => languageChoicePending(user));

  useEffect(() => {
    setLangPending(languageChoicePending(user));
    const onChosen = () => setLangPending(false);
    window.addEventListener(LANGUAGE_CHOSEN_EVENT, onChosen);
    return () => window.removeEventListener(LANGUAGE_CHOSEN_EVENT, onChosen);
  }, [user?.id, user?.role, user?.locale]);

  useEffect(() => {
    // Not for platform staff viewing or assisting a school: the tour is the school admin's.
    if (!role || langPending || isInsideSchool()) return;
    const key = getTourKey(role);
    let done: string | null = null;
    try {
      done = localStorage.getItem(key);
    } catch {
      return undefined; // storage blocked: it could never be remembered as seen
    }
    if (!done) {
      // Small delay so layouts render first
      const t = setTimeout(() => setShowTour(true), 800);
      return () => clearTimeout(t);
    }
    return undefined;
  }, [role, langPending]);

  const launchTour = () => setShowTour(true);
  const closeTour = () => setShowTour(false);

  return { showTour, launchTour, closeTour };
}
