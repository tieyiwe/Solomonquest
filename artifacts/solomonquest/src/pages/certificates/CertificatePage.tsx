import { useEffect } from "react";
import { Link, useParams } from "wouter";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, Copy, Download, Share2, ShieldCheck, ShieldOff } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useAuth } from "@/contexts/AuthContext";
import { apiJson } from "@/lib/apiClient";
import { CertificateCanvas, CertificateView, verifyUrlFor } from "@/components/certificates/CertificateView";
import { awardName, certificateToData, type Certificate } from "@/components/certificates/certApi";
import { rich } from "@/components/public/RichText";
import { t } from "@/i18n";
import { formatDate } from "@/i18n/format";

/** Certificate dates are calendar dates (stored at UTC midnight). */
const certDate = (d: string) => formatDate(d, { year: "numeric", month: "long", day: "numeric", timeZone: "UTC" });

// Print stylesheet: one A4-landscape page, no margins, only the certificate.
// "Download PDF" opens the browser's print dialog, where "Save as PDF" gives
// a vector PDF (text stays selectable and crisp at any zoom).
const PRINT_CSS = `
@media print {
  @page { size: A4 landscape; margin: 0; }
  html, body { margin: 0 !important; padding: 0 !important; background: #fff !important; }
  body * { visibility: hidden !important; }
  .cert-print-root, .cert-print-root * { visibility: visible !important; }
  .cert-print-root { display: block !important; position: fixed; left: 0; top: 0; width: 297mm; height: 209.5mm; overflow: hidden; }
}
`;

export default function CertificatePage() {
  const { id } = useParams<{ id: string }>();
  const { user } = useAuth();
  const { data: cert, isLoading, error } = useQuery({
    queryKey: ["certificate", id],
    queryFn: () => apiJson<Certificate>(`/api/certificates/${id}`),
    enabled: !!id,
  });

  useEffect(() => {
    if (!cert) return;
    const prev = document.title;
    // Becomes the default file name in "Save as PDF".
    document.title = `${cert.title} - ${cert.studentName} - ${awardName(cert)}`.replace(/[\\/:*?"<>|]/g, "");
    return () => { document.title = prev; };
  }, [cert]);

  const back =
    user?.role === "admin" || user?.role === "super_admin"
      ? "/dashboard/admin/certificates"
      : user?.role === "parent"
      ? "/dashboard/parent"
      : user?.role === "teacher"
      ? "/dashboard/teacher"
      : "/dashboard/student/certificates";

  const copyLink = () => {
    if (!cert) return;
    navigator.clipboard?.writeText(verifyUrlFor(cert.verificationCode)).then(
      () => toast.success(t("verify.certPage.copied")),
      () => toast.error(t("verify.certPage.copyFailed")),
    );
  };

  // Phones (and some computers) have a native share sheet: send the
  // verification link straight to a messaging app or email.
  const canShare = typeof navigator !== "undefined" && typeof navigator.share === "function";
  const shareLink = () => {
    if (!cert) return;
    navigator.share({ title: awardName(cert), url: verifyUrlFor(cert.verificationCode) }).catch(() => {
      /* dismissed */
    });
  };

  return (
    <div className="min-h-screen bg-muted/40">
      <style>{PRINT_CSS}</style>
      <div className="mx-auto max-w-6xl px-4 py-4 sm:py-6 print:hidden sq-wrap-buttons">
        <div className="mb-4 flex flex-wrap items-center gap-2">
          <Button asChild variant="ghost" size="sm" className="-ml-2">
            <Link href={back}><ArrowLeft className="mr-1.5 h-4 w-4" /> {t("common.back")}</Link>
          </Button>
          <div className="ml-auto flex flex-wrap gap-2">
            {canShare && (
              <Button variant="outline" size="sm" onClick={shareLink} disabled={!cert} data-testid="share-certificate">
                <Share2 className="mr-1.5 h-4 w-4" aria-hidden="true" /> {t("common.share")}
              </Button>
            )}
            <Button variant="outline" size="sm" onClick={copyLink} disabled={!cert}>
              <Copy className="mr-1.5 h-4 w-4" /> {t("verify.certPage.copyLink")}
            </Button>
            <Button size="sm" onClick={() => window.print()} disabled={!cert} data-testid="download-pdf">
              <Download className="mr-1.5 h-4 w-4" /> {t("verify.certPage.downloadPdf")}
            </Button>
          </div>
        </div>

        {isLoading ? (
          <Skeleton className="aspect-[297/210] w-full rounded-md" />
        ) : error || !cert ? (
          <div className="rounded-xl border bg-card p-10 text-center">
            <p className="font-semibold">{t("verify.certPage.notFound")}</p>
            <p className="mt-1 text-sm text-muted-foreground">{(error as Error)?.message ?? t("verify.certPage.mayBeRemoved")}</p>
          </div>
        ) : (
          <>
            <CertificateView data={certificateToData(cert)} titleAs="h1" />
            <div className="mt-4 flex flex-col gap-1 text-sm text-muted-foreground sm:flex-row sm:items-center sm:justify-between">
              <span className="flex items-center gap-1.5">
                {cert.status === "valid" ? (
                  <><ShieldCheck className="h-4 w-4 text-success" /> {t("verify.certPage.validIssued", { date: certDate(cert.issuedAt) })}</>
                ) : (
                  <><ShieldOff className="h-4 w-4 text-destructive" /> {cert.revokedAt ? t("verify.certPage.revokedOn", { date: certDate(cert.revokedAt) }) : t("verify.certPage.revoked")}</>
                )}
              </span>
              <span>
                {rich(t("verify.certPage.tip"), { b: (s) => <strong>{s}</strong> })}
              </span>
            </div>
          </>
        )}
      </div>
      {cert && (
        <div className="cert-print-root hidden" aria-hidden="true">
          <CertificateCanvas data={certificateToData(cert)} />
        </div>
      )}
    </div>
  );
}
