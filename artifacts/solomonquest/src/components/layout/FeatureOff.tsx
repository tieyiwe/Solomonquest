import { Link } from "wouter";
import { Ban, Eye } from "lucide-react";
import { Button } from "@/components/ui/button";
import { t } from "@/i18n";
import { useAuth } from "@/contexts/AuthContext";
import { useMyFeatures, type RoleFeature } from "@/lib/roleFeatures";
import { SchoolTopBar } from "@/components/schools/SchoolTopBar";
import { StudiesInOtherProfile } from "@/components/roles/RoleSwitch";

/** A page of a feature the school switched off for this role: says so instead of failing. */
export function FeatureGate({ feature, children }: { feature: RoleFeature; children: React.ReactNode }) {
  const features = useMyFeatures();
  const { user } = useAuth();
  if (features[feature]) return <>{children}</>;
  const home = user?.role === "teacher" ? "/dashboard/teacher" : user?.role === "parent" ? "/dashboard/parent" : "/dashboard/student";
  // The page still says which school it speaks for (someone in two schools may
  // have it on in the other one), with the switcher and the account menu.
  return (
    <div className="flex min-h-screen flex-col bg-background" data-testid="feature-off">
      <SchoolTopBar title={t("layout.featureOff.title")} />
      <div className="flex flex-1 items-center justify-center px-4 py-8">
        <div className="max-w-md w-full">
        {/* Off for staff, but theirs as a student: a notice for the student in them leads here. */}
        <StudiesInOtherProfile />
        <div className="rounded-xl border bg-card p-6 text-center space-y-3">
          <Ban className="h-8 w-8 mx-auto text-muted-foreground" aria-hidden />
          <h1 className="text-lg font-semibold">{t("layout.featureOff.title")}</h1>
          <p className="text-sm text-muted-foreground">{t("layout.featureOff.body")}</p>
          <Button asChild>
            <Link href={home}>{t("layout.featureOff.back")}</Link>
          </Button>
        </div>
        </div>
      </div>
    </div>
  );
}

/** Where the box to write in would be, for someone who may only read here. */
export function ReadOnlyNote() {
  return (
    <p className="flex items-center justify-center gap-2 border-t bg-muted/40 px-4 py-4 pb-[calc(1rem+env(safe-area-inset-bottom,0px))] text-center text-sm text-muted-foreground" data-testid="read-only-note">
      <Eye className="h-4 w-4 shrink-0" aria-hidden="true" />{t("permissions.readOnlyHere")}
    </p>
  );
}
