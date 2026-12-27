import { Link, useLocation } from "wouter";
import { ClipboardCheck, Mail, MessagesSquare } from "lucide-react";
import { getTeacherLinks, type NavLink } from "@/components/layout/navConfig";
import { navIconActive, navIconIdle, navItemClass } from "@/components/layout/navStyles";
import { useMyFeatures, withFeatures } from "@/lib/roleFeatures";
import { t } from "@/i18n";

/**
 * The menu of the two teacher pages that draw their own shell (the home page
 * and Analytics). They each had a list of their own: "Dashboard" and "My
 * Courses" opened the same page and were both shown as the current one,
 * Calendar, Attendance, At-risk students, Reminders, Question Banks and Help
 * sessions were missing, and each entry was a button inside a link (two Tab
 * stops for one thing). Now: the teacher menu every other page has
 * (getTeacherLinks), with the three entries only these pages offered.
 */
function links(): NavLink[] {
  const out: NavLink[] = [];
  for (const l of getTeacherLinks()) {
    if (l.href === "/help") continue; // these pages open the Help Center from their footer
    out.push(l);
    if (l.href === "/dashboard/teacher/gradebook") out.push({ href: "/dashboard/teacher/quizzes", label: t("teacher.nav.quizzes"), icon: ClipboardCheck, exact: false });
    if (l.href === "/chat") {
      out.push({ href: "/forum", label: t("nav.forum"), icon: MessagesSquare, exact: false });
      out.push({ href: "/messages", label: t("nav.messages"), icon: Mail, exact: false });
    }
  }
  return out;
}

export function TeacherSideNav({ onNavigate }: { onNavigate?: () => void }) {
  const [location] = useLocation();
  const features = useMyFeatures();
  return (
    <nav aria-label={t("teacher.nav.mainNavigation")} className="flex-1 overflow-y-auto py-3 px-3 space-y-0.5" data-testid="teacher-side-nav">
      {withFeatures(links(), features).map(({ href, label, icon: Icon, exact }) => {
        const active = location === href || (!exact && location.startsWith(`${href}/`));
        return (
          <Link key={href} href={href} onClick={onNavigate} aria-current={active ? "page" : undefined} className={navItemClass(active)}>
            <Icon className={active ? navIconActive : navIconIdle} aria-hidden="true" />
            <span className="flex-1 text-left">{label}</span>
          </Link>
        );
      })}
    </nav>
  );
}
