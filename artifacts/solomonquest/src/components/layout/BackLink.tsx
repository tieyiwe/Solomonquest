import { ArrowLeft } from "lucide-react";
import { Link } from "wouter";
import { cn } from "@/lib/utils";

/**
 * Quiet "← Back to …" link that sits above a page title, like a breadcrumb.
 * Small caps, muted, with the brand accent on hover and focus.
 */
export function BackLink({ href, label, className }: { href: string; label: string; className?: string }) {
  return (
    <Link
      href={href}
      className={cn(
        "group max-md:hidden inline-flex items-center gap-2 min-h-10 -mt-1 mb-1 text-[0.72rem] font-semibold uppercase tracking-[0.14em] text-muted-foreground transition-colors hover:text-foreground print:hidden",
        className,
      )}
    >
      <ArrowLeft className="h-3.5 w-3.5 transition-transform duration-200 group-hover:-translate-x-0.5 motion-reduce:transition-none" aria-hidden="true" />
      <span>{label}</span>
    </Link>
  );
}
