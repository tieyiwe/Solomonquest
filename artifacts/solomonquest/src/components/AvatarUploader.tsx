import { useState } from "react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import Avatar from "@/components/Avatar";
import { t } from "@/i18n";

const DEFAULT_AVATARS = ["🦁", "🐻", "🦊", "🐼", "🦋", "🌟", "🎯", "🚀"];

const BG_COLORS = [
  // Categorical identity colors (same in light and dark; all >= 4.5:1 with white initials)
  "bg-indigo-600",
  "bg-violet-600",
  "bg-sky-700",
  "bg-emerald-700",
  "bg-amber-700",
  "bg-rose-600",
  "bg-pink-500",
  "bg-teal-500",
];

interface AvatarUploaderProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  user?: {
    first_name?: string;
    last_name?: string;
    avatar_url?: string;
  };
  onSaved?: () => void;
}

export default function AvatarUploader({ open, onOpenChange, user, onSaved }: AvatarUploaderProps) {
  const [selectedDefaultIndex, setSelectedDefaultIndex] = useState<number | null>(null);
  const [customUrl, setCustomUrl] = useState("");
  const [previewUrl, setPreviewUrl] = useState("");
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const previewUser = (): { first_name?: string; last_name?: string; avatar_url?: string } => {
    if (selectedDefaultIndex !== null) {
      return { ...user, avatar_url: `default:${selectedDefaultIndex}` };
    }
    if (previewUrl) {
      return { ...user, avatar_url: previewUrl };
    }
    return user ?? {};
  };

  const handleSave = async () => {
    setIsSaving(true);
    setError(null);

    try {
      let body: Record<string, unknown>;

      if (selectedDefaultIndex !== null) {
        body = { avatar_type: "default", avatar_index: selectedDefaultIndex };
      } else if (customUrl.trim()) {
        body = { avatar_url: customUrl.trim() };
      } else {
        setError(t("profile.avatar.selectOne"));
        setIsSaving(false);
        return;
      }

      const res = await fetch("/api/users/me/avatar", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });

      if (!res.ok) {
        const json = await res.json().catch(() => ({}));
        throw new Error((json as { error?: string }).error ?? t("profile.picture.saveFailed"));
      }

      onOpenChange(false);
      if (onSaved) {
        onSaved();
      } else {
        window.location.reload();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : t("profile.avatar.error"));
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{t("profile.avatar.title")}</DialogTitle>
        </DialogHeader>

        <div className="flex flex-col items-center gap-6 py-2">
          {/* Current / preview avatar */}
          <Avatar user={previewUser()} size="xl" />

          {/* Default avatar grid */}
          <div className="w-full">
            <p className="text-sm font-medium text-foreground/80 mb-2">{t("profile.avatar.chooseDefault")}</p>
            <div className="grid grid-cols-4 gap-3">
              {DEFAULT_AVATARS.map((emoji, idx) => (
                <button
                  key={idx}
                  type="button"
                  onClick={() => {
                    setSelectedDefaultIndex(idx);
                    setCustomUrl("");
                    setPreviewUrl("");
                  }}
                  className={`flex items-center justify-center rounded-full text-2xl w-14 h-14 mx-auto transition-all
                    ${BG_COLORS[idx]}
                    ${selectedDefaultIndex === idx
                      ? "ring-4 ring-primary ring-offset-2 scale-110"
                      : "opacity-80 hover:opacity-100 hover:scale-105"
                    }`}
                  aria-label={t("profile.avatar.defaultN", { n: idx + 1 })}
                >
                  {emoji}
                </button>
              ))}
            </div>
          </div>

          {/* Custom image URL */}
          <div className="w-full">
            <p className="text-sm font-medium text-foreground/80 mb-1">{t("profile.avatar.customUrl")}</p>
            <p className="text-xs text-muted-foreground mb-2">
              {t("profile.avatar.customHint")}
            </p>
            <div className="flex gap-2">
              <Input
                type="url"
                placeholder="https://..."
                value={customUrl}
                onChange={(e) => {
                  setCustomUrl(e.target.value);
                  setSelectedDefaultIndex(null);
                }}
                className="flex-1"
              />
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setPreviewUrl(customUrl.trim())}
                disabled={!customUrl.trim()}
              >
                {t("profile.avatar.preview")}
              </Button>
            </div>
          </div>

          {error && (
            <p className="text-sm text-destructive w-full">{error}</p>
          )}

          {/* Actions */}
          <div className="flex gap-3 w-full justify-end">
            <Button
              variant="outline"
              onClick={() => onOpenChange(false)}
              disabled={isSaving}
            >
              {t("common.cancel")}
            </Button>
            <Button onClick={handleSave} disabled={isSaving}>
              {isSaving ? t("profile.avatar.saving") : t("common.save")}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
