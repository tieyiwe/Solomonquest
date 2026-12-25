import { useEffect, useRef, useState } from "react";
import { OwnerOnlyNote, useOwnerPowers } from "@/components/ownerPowers/ownerPowers";
import { ConfirmEmailNotice, isEmailUnverified } from "@/components/account/ConfirmEmailNotice";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { Skeleton } from "@/components/ui/skeleton";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { toast } from "sonner";
import { ImagePlus, Info, Loader2, Trash2 } from "lucide-react";
import { supabase } from "@/lib/supabase";
import { EXT_FOR_IMAGE_TYPE, shrinkImage } from "@/lib/imageShrink";
import { apiJson } from "@/components/accounting/shared";
import { t } from "@/i18n";
import { LIMITS, QR_TYPES, looksLikeZelleHandle, type ZelleSettingsView } from "./zelleApi";
import { RecipientBlock, Steps } from "./ZellePayPanel";

const SAMPLE_MEMO = "SQ-7K2F9";

/** Storage path of a QR we uploaded (school-logos/<school>/zelle-qr-*), from its public URL. */
function qrPath(url: string | null): string | null {
  if (!url) return null;
  const m = /\/object\/public\/school-assets\/(school-logos\/[^?#]+\/zelle-qr-[^?#/]+)/.exec(url);
  return m ? m[1] : null;
}

/**
 * Accounting > Settings: turn Zelle on, publish the recipient exactly as the
 * school's bank shows it, an optional note and QR code, with a live preview
 * of what payers see.
 */
export function ZelleSetupCard() {
  const [data, setData] = useState<ZelleSettingsView | null>(null);
  const [enabled, setEnabled] = useState(false);
  const [name, setName] = useState("");
  const [handle, setHandle] = useState("");
  const [note, setNote] = useState("");
  const [qrUrl, setQrUrl] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [touched, setTouched] = useState(false);
  const [pendingAsk, setPendingAsk] = useState<number | null>(null);
  // Changing where payers send money waits for a confirmed email (api-server lib/emailGate.ts).
  const [needsEmail, setNeedsEmail] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  // Where families send money is the owner's to set (or an admin they allow).
  const locked = useOwnerPowers().locked("payouts");

  const apply = (d: ZelleSettingsView) => {
    setData(d);
    setEnabled(d.enabled);
    setName(d.recipientName);
    setHandle(d.handleDisplay || d.handle);
    setNote(d.instructions);
    setQrUrl(d.qrUrl);
  };

  useEffect(() => {
    apiJson<ZelleSettingsView>("/api/accounting/zelle/settings")
      .then(apply)
      .catch((e) => setLoadError(e.message));
  }, []);

  const handleOk = !handle.trim() || looksLikeZelleHandle(handle);
  const nameMissing = enabled && !name.trim();
  const handleMissing = enabled && !handle.trim();
  const dirty =
    !!data &&
    (enabled !== data.enabled || name !== data.recipientName || handle !== (data.handleDisplay || data.handle) || note !== data.instructions || qrUrl !== data.qrUrl);
  // Missing fields are explained on Save (see `touched`), so the button stays usable.
  const canSave = dirty && handleOk && !saving && !uploading && !locked;

  const save = async (confirmPending = false) => {
    setTouched(true);
    if (!handleOk || nameMissing || handleMissing) return;
    setSaving(true);
    const oldQr = data?.qrUrl ?? null;
    try {
      const d = await apiJson<ZelleSettingsView>("/api/accounting/zelle/settings", {
        method: "PUT",
        body: JSON.stringify({ enabled, recipientName: name, handle, instructions: note, qrUrl, confirmPending }),
      });
      apply({ ...data!, ...d });
      setPendingAsk(null);
      toast.success(t("zelle.setup.saved"));
      // The old QR file is no longer used: tidy it up (best effort).
      const oldPath = qrPath(oldQr);
      if (oldPath && oldQr !== d.qrUrl) void supabase.storage.from("school-assets").remove([oldPath]);
    } catch (e: any) {
      const body = e?.body as { code?: string; pendingCount?: number } | undefined;
      if (body?.code === "pending_reports") setPendingAsk(body.pendingCount ?? 1);
      else if (isEmailUnverified(e)) setNeedsEmail(true);
      else toast.error(e?.message || t("zelle.setup.saveFailed"));
    } finally {
      setSaving(false);
    }
  };

  const upload = async (file: File) => {
    if (!data?.schoolId) return;
    if (!QR_TYPES.includes(file.type)) {
      toast.error(t("zelle.setup.qrType"));
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      toast.error(t("zelle.setup.qrSize"));
      return;
    }
    setUploading(true);
    try {
      // Keep the code sharp: at most 1024px, near-lossless.
      const image = await shrinkImage(file, { maxSide: 1024, quality: 1, keepUnderBytes: 1536 * 1024 });
      const type = image.type || file.type;
      const ext = EXT_FOR_IMAGE_TYPE[type] ?? "png";
      const path = `school-logos/${data.schoolId}/zelle-qr-${Date.now()}.${ext}`;
      const { error } = await supabase.storage.from("school-assets").upload(path, image, { upsert: true, contentType: type });
      if (error) throw new Error(error.message);
      // An unsaved earlier upload in this session is replaced: remove it.
      const prev = qrPath(qrUrl);
      if (prev && qrUrl !== data.qrUrl) void supabase.storage.from("school-assets").remove([prev]);
      const { data: pub } = supabase.storage.from("school-assets").getPublicUrl(path);
      setQrUrl(`${pub.publicUrl}?v=${Date.now()}`);
    } catch (e: any) {
      toast.error(e?.message || t("zelle.setup.qrFailed"));
    } finally {
      setUploading(false);
    }
  };

  if (loadError) return <section className="sq-card p-6 text-sm text-muted-foreground">{loadError}</section>;
  if (!data) return <Skeleton className="h-72 rounded-2xl" />;

  const previewHandle = handle.trim() && handleOk ? handle.trim() : "pay@yourschool.edu";

  return (
    <section className="sq-card overflow-hidden" data-testid="zelle-setup" aria-labelledby="zelle-setup-title">
      <div className="flex flex-wrap items-start justify-between gap-4 px-5 pt-5 sm:px-6 sm:pt-6">
        <div className="min-w-0 flex-1 basis-40">
          <p className="sq-label flex items-center gap-2 text-muted-foreground">
            <span aria-hidden="true" className="h-px w-5 bg-gold" />
            {t("zelle.setup.eyebrow")}
          </p>
          <h2 id="zelle-setup-title" className="mt-2 text-lg font-semibold text-foreground">{t("zelle.setup.title")}</h2>
          <p className="mt-1 text-sm text-muted-foreground">{t("zelle.setup.lead")}</p>
        </div>
        <div className="flex shrink-0 items-center gap-2 pt-1">
          <Label htmlFor="zelle-enabled" className="text-sm">{enabled ? t("zelle.setup.on") : t("zelle.setup.off")}</Label>
          <Switch id="zelle-enabled" checked={enabled} onCheckedChange={setEnabled} disabled={locked} data-testid="zelle-enabled" />
        </div>
      </div>

      <div className="mx-5 mt-4 flex items-start gap-2.5 rounded-xl border border-border/70 bg-muted/40 px-3.5 py-3 text-sm text-foreground sm:mx-6" data-testid="zelle-setup-us-note">
        <Info className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        <p>{t("zelle.setup.usNote")}</p>
      </div>

      {!data.setUp && (
        <p className="mx-5 mt-3 rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-sm sm:mx-6">{t("zelle.setup.notSetUp")}</p>
      )}

      {locked && <OwnerOnlyNote className="mx-5 mt-3 sm:mx-6" />}

      <div className="grid grid-cols-1 gap-6 px-5 py-5 sm:px-6 lg:grid-cols-2">
        <fieldset disabled={locked} className="m-0 min-w-0 space-y-4 border-0 p-0">
          <div className="space-y-1.5">
            <Label htmlFor="zelle-name">{t("zelle.setup.nameLabel")}</Label>
            <Input id="zelle-name" value={name} maxLength={LIMITS.recipientName} onChange={(e) => setName(e.target.value)} aria-invalid={touched && nameMissing} />
            <p className={touched && nameMissing ? "text-xs text-destructive" : "text-xs text-muted-foreground"}>
              {touched && nameMissing ? t("zelle.setup.nameRequired") : t("zelle.setup.nameHelp")}
            </p>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="zelle-handle">{t("zelle.setup.handleLabel")}</Label>
            <Input
              id="zelle-handle"
              value={handle}
              maxLength={LIMITS.handle}
              onChange={(e) => setHandle(e.target.value)}
              inputMode="email"
              autoComplete="off"
              aria-invalid={!handleOk || (touched && handleMissing)}
            />
            <p className={!handleOk || (touched && handleMissing) ? "text-xs text-destructive" : "text-xs text-muted-foreground"}>
              {!handleOk ? t("zelle.setup.handleInvalid") : touched && handleMissing ? t("zelle.setup.handleRequired") : t("zelle.setup.handleHelp")}
            </p>
            {data.pendingCount > 0 && (
              <p className="text-xs text-warning" data-testid="zelle-setup-pending">{t("zelle.setup.pendingWarn", { count: data.pendingCount })}</p>
            )}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="zelle-note-admin">{t("zelle.setup.noteLabel")}</Label>
            <Textarea id="zelle-note-admin" rows={3} value={note} maxLength={LIMITS.instructions} onChange={(e) => setNote(e.target.value)} placeholder={t("zelle.setup.notePlaceholder")} />
            <p className="text-xs text-muted-foreground">{note.length}/{LIMITS.instructions}</p>
          </div>
          <div className="space-y-2">
            <p className="text-sm font-medium text-foreground">{t("zelle.setup.qrLabel")}</p>
            <p className="text-xs text-muted-foreground">{t("zelle.setup.qrHelp")}</p>
            <div className="flex flex-wrap items-center gap-3">
              {qrUrl && <img src={qrUrl} alt={t("zelle.setup.qrPreviewAlt")} className="h-20 w-20 rounded-lg border bg-white object-contain p-1" data-testid="zelle-setup-qr" />}
              <input
                ref={fileRef}
                type="file"
                accept={QR_TYPES.join(",")}
                className="hidden"
                data-testid="zelle-qr-input"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  e.target.value = "";
                  if (f) void upload(f);
                }}
              />
              <Button type="button" variant="outline" size="sm" className="rounded-full" disabled={uploading || !data.schoolId} onClick={() => fileRef.current?.click()}>
                {uploading ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <ImagePlus className="mr-1.5 h-3.5 w-3.5" />}
                {qrUrl ? t("zelle.setup.qrReplace") : t("zelle.setup.qrUpload")}
              </Button>
              {qrUrl && (
                <Button type="button" variant="ghost" size="sm" className="rounded-full text-muted-foreground" onClick={() => setQrUrl(null)} data-testid="zelle-qr-remove">
                  <Trash2 className="mr-1.5 h-3.5 w-3.5" />
                  {t("zelle.setup.qrRemove")}
                </Button>
              )}
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-3 pt-1">
            <Button onClick={() => save(false)} disabled={!canSave} className="rounded-full px-6" data-testid="zelle-save">
              {saving && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}
              {t("zelle.setup.save")}
            </Button>
            {dirty && <span className="text-xs text-muted-foreground">{t("zelle.setup.unsaved")}</span>}
          </div>
        </fieldset>

        <div className="space-y-3" data-testid="zelle-preview">
          <p className="sq-label text-muted-foreground">{t("zelle.setup.preview")}</p>
          <div className="space-y-4 rounded-2xl border border-dashed border-border p-4">
            <p className="text-sm font-semibold text-foreground">{t("zelle.pay.title")}</p>
            <RecipientBlock
              preview
              zelle={{ recipientName: name.trim() || t("zelle.setup.previewName"), handle: previewHandle, handleDisplay: previewHandle, handleType: previewHandle.includes("@") ? "email" : "phone", instructions: null, qrUrl }}
              amountCents={25000}
              memoCode={SAMPLE_MEMO}
            />
            <Steps handle={previewHandle} />
            {note.trim() && <p className="text-sm text-foreground whitespace-pre-wrap break-words">{note.trim()}</p>}
            {!enabled && <p className="text-xs text-muted-foreground">{t("zelle.setup.previewOff")}</p>}
          </div>
        </div>
      </div>

      {needsEmail && <ConfirmEmailNotice className="mx-5 mb-5 sm:mx-6" />}
      <AlertDialog open={pendingAsk !== null} onOpenChange={(o) => !o && setPendingAsk(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("zelle.setup.pendingTitle")}</AlertDialogTitle>
            <AlertDialogDescription>{t("zelle.setup.pendingBody", { count: pendingAsk ?? 0 })}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("zelle.setup.pendingKeep")}</AlertDialogCancel>
            <AlertDialogAction onClick={() => save(true)} data-testid="zelle-pending-confirm">{t("zelle.setup.pendingSave")}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}
