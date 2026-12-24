import { useRef, useState } from "react";
import { Check, ImageOff, Loader2, Upload } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { COVER_IDS, coverNameKey, coverPath, coverThumb } from "@/lib/coverLibrary";
import { EXT_FOR_IMAGE_TYPE, shrinkCover } from "@/lib/imageShrink";
import { supabase } from "@/lib/supabase";
import { t } from "@/i18n";

const TYPES = ["image/jpeg", "image/png", "image/webp"];
const MAX_INPUT = 20 * 1024 * 1024;
/** The school-assets bucket takes no more (storage-buckets.sql). */
const MAX_STORED = 5 * 1024 * 1024;

/** The path in the school-assets bucket of a cover this school uploaded, or null. */
function uploadedPath(url: string, schoolId: string): string | null {
  const m = /\/school-assets\/(school-logos\/([0-9a-f-]{36})\/cover-\d+\.(?:webp|jpg|png))$/.exec(url);
  return m && m[2] === schoolId ? m[1] : null;
}

/** Deletes this school's uploaded covers of `known` that aren't in `used`. Returns the ones removed; never throws. */
export async function removeUnusedCovers(schoolId: string | undefined, known: string[], used: string[]): Promise<string[]> {
  if (!schoolId) return [];
  const gone = known.filter((u) => !used.includes(u) && uploadedPath(u, schoolId));
  if (!gone.length) return [];
  const { error } = await supabase.storage.from("school-assets").remove(gone.map((u) => uploadedPath(u, schoolId)!)).catch((error: unknown) => ({ error }));
  return error ? [] : gone;
}

/**
 * A cover for the school: one of the built-in designs (files of the app, no
 * storage used), or the school's own picture, made smaller in the browser
 * before it is stored.
 */
export function CoverPicker({ open, onOpenChange, value, onPick, schoolId }: { open: boolean; onOpenChange: (v: boolean) => void; value: string; onPick: (url: string) => void; schoolId?: string }) {
  const input = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);

  const upload = async (file: File | undefined) => {
    if (!file || !schoolId) return;
    if (!TYPES.includes(file.type)) return void toast.error(t("admin.branding.coverType"));
    if (file.size > MAX_INPUT) return void toast.error(t("admin.branding.coverTooBig"));
    setUploading(true);
    try {
      const image = await shrinkCover(file);
      const type = image.type || file.type;
      if (image.size > MAX_STORED) throw new Error("too big");
      const path = `school-logos/${schoolId}/cover-${Date.now()}.${EXT_FOR_IMAGE_TYPE[type]}`;
      const { error } = await supabase.storage.from("school-assets").upload(path, image, { contentType: type, cacheControl: "31536000" });
      if (error) throw error;
      onPick(supabase.storage.from("school-assets").getPublicUrl(path).data.publicUrl);
    } catch {
      toast.error(t("admin.branding.coverFailed"));
    } finally {
      setUploading(false);
      if (input.current) input.current.value = "";
    }
  };

  const tile = "group relative block w-full overflow-hidden rounded-lg border-2 bg-muted text-left transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary";
  return (
    <Dialog open={open} onOpenChange={(v) => !uploading && onOpenChange(v)}>
      <DialogContent className="max-h-[90dvh] max-w-3xl overflow-y-auto" data-testid="cover-picker">
        <DialogHeader>
          <DialogTitle>{t("admin.branding.coverDialogTitle")}</DialogTitle>
          <DialogDescription>{t("admin.branding.coverDialogBody")}</DialogDescription>
        </DialogHeader>
        <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3">
          {COVER_IDS.map((id) => {
            const chosen = value === coverPath(id);
            return (
              <li key={id} className="min-w-0">
                <button type="button" onClick={() => onPick(coverPath(id))} disabled={uploading} aria-pressed={chosen} className={`${tile} ${chosen ? "border-primary" : "border-transparent hover:border-primary/60"}`} data-testid={`cover-${id}`}>
                  <img src={coverThumb(id)} alt="" width={400} height={225} loading="lazy" decoding="async" className="aspect-video w-full object-cover" />
                  <span className="block break-words px-2 py-1.5 text-xs font-medium text-foreground">{t(coverNameKey(id))}</span>
                  {chosen ? (
                    <span className="absolute right-1.5 top-1.5 inline-flex items-center gap-1 rounded-full bg-primary px-2 py-0.5 text-[11px] font-semibold text-primary-foreground">
                      <Check className="h-3 w-3" aria-hidden="true" />{t("admin.branding.coverInUse")}
                    </span>
                  ) : null}
                </button>
              </li>
            );
          })}
        </ul>
        <div className="flex flex-col gap-3 border-t border-border pt-4 sm:flex-row sm:items-center">
          <input ref={input} type="file" accept={TYPES.join(",")} className="hidden" onChange={(e) => void upload(e.target.files?.[0])} data-testid="cover-file" />
          <Button type="button" onClick={() => input.current?.click()} disabled={uploading || !schoolId} className="shrink-0 max-sm:min-h-10" data-testid="cover-upload">
            {uploading ? <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" /> : <Upload className="mr-2 h-4 w-4" aria-hidden="true" />}
            {uploading ? t("admin.branding.uploading") : t("admin.branding.coverUpload")}
          </Button>
          <p className="min-w-0 flex-1 text-xs text-muted-foreground">{t("admin.branding.coverUploadHint")}</p>
          {value ? (
            <Button type="button" variant="ghost" onClick={() => onPick("")} disabled={uploading} className="shrink-0 max-sm:min-h-10" data-testid="cover-none">
              <ImageOff className="mr-2 h-4 w-4" aria-hidden="true" />{t("admin.branding.coverNone")}
            </Button>
          ) : null}
        </div>
      </DialogContent>
    </Dialog>
  );
}
