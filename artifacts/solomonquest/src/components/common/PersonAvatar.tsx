import { UserRound } from "lucide-react";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { personInitials } from "@/lib/initials";
import { cn } from "@/lib/utils";

// Identity colours with white text at 4.5:1 or better (WCAG AA for small
// bold text). Not theme tokens: a school's primary colour can be light, and
// the circle must stay readable on light and dark backgrounds alike (the
// ring keeps its edge visible on dark mode's near-black).
const COLORS = ["#1d4ed8", "#15803d", "#b45309", "#be185d", "#6d28d9", "#0e7490", "#c2410c", "#4338ca"];

function colorFor(key: string): string {
  let h = 0;
  for (let i = 0; i < key.length; i++) h = key.charCodeAt(i) + ((h << 5) - h);
  return COLORS[Math.abs(h) % COLORS.length];
}

export interface AvatarPerson {
  id?: string | null;
  firstName?: string | null;
  lastName?: string | null;
  email?: string | null;
  avatarUrl?: string | null;
}

/**
 * A person's avatar: their photo, else their initials on a colour of their
 * own (lib/initials.ts), else a person icon when there is no name or e-mail
 * to go on. Never a generic letter.
 */
export function PersonAvatar({ person, className = "h-8 w-8", textClassName = "text-xs" }: { person: AvatarPerson | null | undefined; className?: string; textClassName?: string }) {
  const initials = personInitials(person);
  const color = colorFor(person?.id || person?.email || initials || "?");
  return (
    <Avatar className={cn("ring-1 ring-black/10 dark:ring-white/25", className)}>
      {person?.avatarUrl ? <AvatarImage src={person.avatarUrl} /> : null}
      <AvatarFallback
        className={cn("font-semibold text-white", textClassName)}
        style={{ backgroundColor: color }}
        data-testid="avatar-initials"
        aria-hidden="true"
      >
        {initials ? <span className="leading-none tracking-tight">{initials}</span> : <UserRound className="h-[55%] w-[55%]" aria-hidden="true" />}
      </AvatarFallback>
    </Avatar>
  );
}
