import { t } from "@/i18n";

/** What must be completed before joining, as the public pages receive it. */
export interface PublicPrerequisite {
  kind: "program" | "course";
  name: string;
  /** The school may let in someone who hasn't completed it. */
  canApprove: boolean;
}

export function PrerequisiteNote({ value, detail, className = "" }: { value: PublicPrerequisite | null | undefined; /** Also what someone who hasn't completed it can do: apply, or ask to enroll. */ detail?: "apply" | "enroll"; className?: string }) {
  if (!value) return null;
  return (
    <p className={`break-words ${className}`} data-testid="prerequisite-note">
      {t("schoolSite.prerequisite.requires", { name: value.name })}
      {detail && <span className="block">{t(!value.canApprove ? "schoolSite.prerequisite.strict" : detail === "apply" ? "schoolSite.prerequisite.canApply" : "schoolSite.prerequisite.canAsk")}</span>}
    </p>
  );
}
