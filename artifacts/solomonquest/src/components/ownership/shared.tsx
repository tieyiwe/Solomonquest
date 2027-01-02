import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { getGetMySchoolQueryKey, useGetMySchool } from "@workspace/api-client-react";
import { useAuth } from "@/contexts/AuthContext";
import { Loader2 } from "lucide-react";
import { t } from "@/i18n";
import { api, ApiError } from "@/lib/admissions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";

/**
 * School ownership (api-server routes/ownership-transfer.ts): the status the
 * owner's cards and the console read, the password prompt, and the
 * refusals in the reader's language.
 */

export interface Candidate {
  id: string;
  firstName: string | null;
  lastName: string | null;
  email: string | null;
  role: string | null;
  emailVerified: boolean;
}

export interface PendingTransfer {
  id: string;
  status: string;
  toUserId: string;
  toName: string;
  fromName: string;
  expiresAt: string;
  createdAt: string;
  attemptsLeft: number;
}

export interface OwnershipStatus {
  as: "owner" | "super_admin";
  school: { id: string; name: string; ownerId: string | null; ownerName: string };
  keyConfigured: boolean;
  emailVerified: boolean;
  code: { exists: boolean; createdAt: string | null; revealedAt: string | null };
  pending: PendingTransfer | null;
  candidates: Candidate[];
  revealSeconds: number;
  ttlHours: number;
}

export const ownershipKey = (schoolId: string | undefined) => ["ownership-transfer", schoolId ?? ""] as const;

/** The owner's (or a super admin's) view of the school's ownership; null for everyone else (403). */
export function useOwnership(schoolId: string | undefined) {
  return useQuery({
    queryKey: ownershipKey(schoolId),
    queryFn: () =>
      api<OwnershipStatus>(`/schools/${schoolId}/ownership-transfer`).catch((err) => {
        if (err instanceof ApiError && (err.status === 403 || err.status === 404)) return null;
        throw err;
      }),
    enabled: !!schoolId,
    staleTime: 15_000,
    retry: false,
  });
}

/**
 * Whether the signed-in person owns the school they're working in (the
 * owner-only help guide; the API decides everything else on its own).
 */
export function useIsSchoolOwner(): boolean {
  const { user } = useAuth();
  const { data: school } = useGetMySchool({ query: { queryKey: getGetMySchoolQueryKey(), enabled: !!user?.schoolId } });
  return !!user?.id && (school as { ownerId?: string | null } | undefined)?.ownerId === user.id;
}

export const personName = (c: { firstName?: string | null; lastName?: string | null; email?: string | null }) =>
  [c.firstName, c.lastName].filter(Boolean).join(" ") || c.email || "";

/** No answer, or a server error: it may have been done all the same. Ask before saying that nothing was changed. */
export const answerLost = (err: unknown): boolean => !(err instanceof ApiError) || err.status >= 500;

/** A refusal from the ownership routes, in the reader's language. */
export function ownershipError(err: unknown): string {
  const e = err instanceof ApiError ? err : null;
  switch (e?.code) {
    case "password_incorrect": return t("ownership.errors.passwordIncorrect");
    case "password_required": return t("ownership.errors.passwordRequired");
    case "too_many_attempts": return t("ownership.errors.tooManyAttempts");
    case "password_needed": return t("ownership.errors.passwordNeeded");
    case "not_eligible": case "already_owner": case "new_owner_required": return t("ownership.errors.notEligible");
    case "transfer_pending": return t("ownership.errors.pending");
    case "wrong_transfer_code": return t("ownership.errors.wrongCode", { count: Number(e.body.attemptsLeft ?? 0) });
    case "too_many_wrong_codes": return t("ownership.errors.tooManyCodes");
    case "code_changed": return t("ownership.errors.codeChanged");
    case "transfer_expired": return t("ownership.errors.expired");
    case "transfer_closed": case "transfer_cancelled": case "transfer_accepted": return t("ownership.errors.closed");
    case "transfer_not_found": return t("ownership.errors.notFound");
    case "wrong_school": return t("ownership.errors.wrongSchool");
    case "transfer_key_missing": return t("ownership.code.keyMissing");
    case "reason_required": return t("ownership.errors.reasonRequired");
    case "recipient_unverified": return t("ownership.errors.recipientUnverified");
    case "email_unverified": return t("ownership.unverified.title");
    default: return t("ownership.errors.generic");
  }
}

/** "Enter your password" before a sensitive step. */
export function PasswordDialog({
  open,
  title,
  body,
  confirmLabel,
  onClose,
  onConfirm,
  testId = "ownership-password",
}: {
  open: boolean;
  title: string;
  body?: string;
  confirmLabel?: string;
  onClose: () => void;
  /** Resolves to an error message to show, or null when done. */
  onConfirm: (password: string) => Promise<string | null>;
  testId?: string;
}) {
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const close = () => {
    setPassword("");
    setError("");
    onClose();
  };
  const submit = async () => {
    if (!password) {
      setError(t("ownership.errors.passwordRequired"));
      return;
    }
    setBusy(true);
    setError("");
    try {
      const problem = await onConfirm(password);
      if (problem) setError(problem);
      else {
        setPassword("");
        onClose();
      }
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={open} onOpenChange={(v) => !v && !busy && close()}>
      <DialogContent className="sm:max-w-md" data-testid={testId}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{body ?? t("ownership.passwordPrompt")}</DialogDescription>
        </DialogHeader>
        <form
          className="space-y-3 pt-1"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <div className="space-y-1.5">
            <Label htmlFor={`${testId}-input`}>{t("ownership.password")}</Label>
            <Input
              id={`${testId}-input`}
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(e) => {
                setPassword(e.target.value);
                setError("");
              }}
              autoFocus
              aria-invalid={!!error}
              data-testid={`${testId}-input`}
            />
          </div>
          {error && <p role="alert" className="text-sm text-destructive" data-testid={`${testId}-error`}>{error}</p>}
          <div className="flex flex-wrap justify-end gap-2">
            <Button type="button" variant="outline" onClick={close} disabled={busy}>{t("ownership.cancel")}</Button>
            <Button type="submit" disabled={busy} data-testid={`${testId}-confirm`}>
              {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
              {confirmLabel ?? t("ownership.continue")}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
