import { useEffect, useState } from "react";
import { getTourKey, type UserRole } from "./tourKey";

export function useTour(role?: UserRole | null) {
  const [showTour, setShowTour] = useState(false);

  useEffect(() => {
    if (!role) return;
    const key = getTourKey(role);
    const done = localStorage.getItem(key);
    if (!done) {
      // Small delay so layouts render first
      const t = setTimeout(() => setShowTour(true), 800);
      return () => clearTimeout(t);
    }
    return undefined;
  }, [role]);

  const launchTour = () => setShowTour(true);
  const closeTour = () => setShowTour(false);

  return { showTour, launchTour, closeTour };
}
