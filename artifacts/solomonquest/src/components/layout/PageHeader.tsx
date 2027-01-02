import { ArrowLeft } from "lucide-react";
import { Link } from "wouter";
import { ReactNode } from "react";
import { cn } from "@/lib/utils";
import { t } from "@/i18n";

interface PageHeaderProps {
  title: ReactNode;
  /** One line under the title explaining the page. */
  description?: ReactNode;
  /** Small icon shown in a tinted tile before the title. */
  icon?: React.ComponentType<{ className?: string }>;
  backHref?: string;
  /** Buttons on the right (stack under the title on phones). */
  actions?: ReactNode;
  /** @deprecated use `actions` */
  action?: ReactNode;
  /** Small-caps line above the title (section name, e.g. "Finance"). */
  eyebrow?: ReactNode;
  className?: string;
}

/**
 * Standard page header: title, optional description and actions.
 * Usage: <PageHeader title="Users" description="Manage everyone at your school." actions={<Button>Invite</Button>} />
 */
export default function PageHeader({ title, description, icon: Icon, backHref, actions, action, eyebrow, className }: PageHeaderProps) {
  const right = actions ?? action;
  return (
    <header className={cn("flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between mb-8", className)}>
      <div className="flex items-start gap-3 min-w-0">
        {backHref && (
          <Link
            href={backHref}
            aria-label={t("common.back")}
            className="max-md:hidden mt-0.5 p-2 -ml-2 rounded-full text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
          >
            <ArrowLeft className="h-5 w-5" />
          </Link>
        )}
        {Icon && (
          <div className="hidden sm:flex mt-1 h-11 w-11 shrink-0 items-center justify-center rounded-full border border-border bg-card text-primary shadow-sm" aria-hidden="true">
            <Icon className="h-5 w-5" />
          </div>
        )}
        <div className="min-w-0">
          {eyebrow && (
            <p className="sq-label mb-2 flex items-center gap-2.5 text-muted-foreground">
              <span aria-hidden="true" className="h-px w-6 bg-gold" />
              {eyebrow}
            </p>
          )}
          <h1 className="sq-title text-foreground break-words">{title}</h1>
          {description && <p className="mt-2 max-w-2xl text-[0.95rem] leading-relaxed text-muted-foreground">{description}</p>}
        </div>
      </div>
      {right && <div className="flex flex-wrap items-center gap-2 shrink-0">{right}</div>}
    </header>
  );
}

export { PageHeader };
