import { Link } from "wouter";
import { Award, Download } from "lucide-react";
import { StudentLayout } from "@/components/layout/StudentLayout";
import PageHeader from "@/components/layout/PageHeader";
import { EmptyState, LoadingRows } from "@/components/common/States";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { CertificateView, formatCertDate } from "@/components/certificates/CertificateView";
import { awardName, certificateToData } from "@/components/certificates/certApi";
import { useMyCertificates } from "@/components/certificates/MyCertificatesCard";
import { t } from "@/i18n";

export default function StudentCertificates() {
  const { data, isLoading, error } = useMyCertificates();
  return (
    <StudentLayout>
      <PageHeader icon={Award} title={t("certificates.title")} description={t("certificates.description")} />
      {isLoading ? (
        <LoadingRows rows={3} />
      ) : error ? (
        <EmptyState icon={Award} title={t("certificates.loadError")} description={(error as Error).message} />
      ) : !data || data.length === 0 ? (
        <EmptyState icon={Award} title={t("certificates.emptyTitle")} description={t("certificates.emptyDesc")} />
      ) : (
        <div className="grid grid-cols-1 gap-6 md:grid-cols-2">
          {data.map((c) => (
            <div key={c.id} className="space-y-3">
              <Link href={`/certificates/${c.id}`} aria-label={t("certificates.openAria", { title: c.title, name: awardName(c) })} className="block">
                <CertificateView data={certificateToData(c)} className="transition-transform hover:-translate-y-0.5" />
              </Link>
              <div className="flex flex-wrap items-center gap-2">
                <div className="min-w-0 flex-1 basis-32">
                  <div className="truncate font-medium">{awardName(c)}</div>
                  <div className="text-xs text-muted-foreground">{t("certificates.issued", { date: formatCertDate(c.issuedAt) })}</div>
                </div>
                {c.status === "revoked" && <Badge variant="destructive">{t("certificates.revoked")}</Badge>}
                <Button asChild size="sm">
                  <Link href={`/certificates/${c.id}`}><Download className="mr-1.5 h-4 w-4" /> {t("certificates.viewDownload")}</Link>
                </Button>
              </div>
            </div>
          ))}
        </div>
      )}
    </StudentLayout>
  );
}
