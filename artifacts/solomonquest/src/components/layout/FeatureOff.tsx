import { Link } from "wouter";
import { Ban } from "lucide-react";
import { Button } from "@/components/ui/button";
import { t } from "@/i18n";
import { useAuth } from "@/contexts/AuthContext";
import { useMyFeatures, type RoleFeature } from "@/lib/roleFeatures";

/** A page of a feature the school switched off for this role: says so instead of failing. */
export function FeatureGate({ feature, children }: { feature: RoleFeature; children: React.ReactNode }) {
  const features = useMyFeatures();
  const { user } = useAuth();
  if (features[feature]) return <>{children}</>;
  const home = user?.role === "teacher" ? "/dashboard/teacher" : "/dashboard/student";
  return (
    <div className="min-h-screen flex items-center justify-center bg-background px-4" data-testid="feature-off">
      <div className="max-w-md w-full rounded-xl border bg-card p-6 text-center space-y-3">
        <Ban className="h-8 w-8 mx-auto text-muted-foreground" aria-hidden />
        <h1 className="text-lg font-semibold">{t("layout.featureOff.title")}</h1>
        <p className="text-sm text-muted-foreground">{t("layout.featureOff.body")}</p>
        <Button asChild>
          <Link href={home}>{t("layout.featureOff.back")}</Link>
        </Button>
      </div>
    </div>
  );
}
