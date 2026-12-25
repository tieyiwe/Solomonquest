import { publicFetch } from "@/lib/publicFetch";
import type { ZelleRecipient } from "@/components/payments/zelle/zelleApi";
import { hasKey, t } from "@/i18n";
import { formatMoneyCents } from "@/i18n/format";

/**
 * Sponsorships and donations: shapes and helpers. Mirrors
 * api-server/src/routes/giving.ts and lib/sponsorship.ts.
 */

export const RELATIONSHIPS = ["parent", "guardian", "family", "friend", "employer", "church", "organization", "mentor", "other"] as const;
export const PERCENT_STEP = 5;
export const MIN_PERCENT = 5;
export const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export type DonationMethod = "card" | "zelle" | "other";

export interface PublicGiving {
  sponsorship: {
    message: string | null;
    minPercent: number;
    programs: { id: string; minPercent: number; /** Without the registration fee. */ tuition: { amountCents: number; currency: string } | null }[];
  } | null;
  donations: { message: string | null; amounts: number[]; currency: string; methods: DonationMethod[] } | null;
}

export interface Sponsor {
  applicationId: string;
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  relationship: string;
  relationshipOther: string | null;
  percent: number;
  responsibleAt: string;
  contactedAt: string | null;
  sponsorId: string | null;
  linked: boolean;
  accessNote: string | null;
  approvedEmailAt: string | null;
  endedAt: string | null;
  createdAt: string;
}

export interface Sponsorship extends Sponsor {
  status: string;
  studentId: string | null;
  studentName: string;
  studentEmail: string | null;
  programName: string | null;
}

export interface Donation {
  id: string;
  donorName: string;
  donorEmail: string;
  donorPhone: string | null;
  message: string | null;
  amountCents: number;
  refundedCents: number;
  currency: string;
  method: DonationMethod;
  status: "pending" | "received" | "cancelled" | "refunded";
  reference: string;
  receivedAt: string | null;
  thankedAt: string | null;
  createdAt: string;
  thanked?: boolean;
}

export interface GivingSettings {
  available: boolean;
  slug: string | null;
  sponsorshipEnabled: boolean;
  minPercent: number;
  sponsorshipMessage: string | null;
  donationsEnabled: boolean;
  donationMessage: string | null;
  donationInstructions: string | null;
  amounts: number[];
  currency: string;
  methods: DonationMethod[];
  applicationsOpen: boolean;
  programs: { id: string; name: string; isActive: boolean; minPercent: number | null }[];
}

/** On a student's tuition page (StatementPayload.sponsorships). */
export interface StatementSponsorship {
  applicationId: string;
  sponsorName: string;
  percent: number;
  programName: string | null;
  tuitionCents: number | null;
  shareCents: number | null;
  currency: string | null;
  /** The reader is the sponsor. */
  mine: boolean;
}

export interface DonationStarted {
  reference: string;
  url?: string | null;
  zelle?: ZelleRecipient | null;
  instructions?: string | null;
}

/** What the school offers to people who want to give; nothing when it can't be read. */
export async function fetchPublicGiving(schoolId: string): Promise<PublicGiving> {
  const res = await publicFetch(`/api/schools/${encodeURIComponent(schoolId)}/giving/public`);
  if (!res.ok) throw new Error(`giving ${res.status}`);
  return (await res.json()) as PublicGiving;
}

/** From the smallest allowed share to all of it, in steps of 5. */
export function percentOptions(min = MIN_PERCENT): number[] {
  const out: number[] = [];
  for (let p = min; p <= 100; p += PERCENT_STEP) out.push(p);
  // A smallest share that isn't a step (33%): paying for all of it is still offered.
  if (out.at(-1) !== 100) out.push(100);
  return out;
}

export function shareCents(tuitionCents: number, percent: number): number {
  return Math.round((tuitionCents * percent) / 100);
}

export function relationshipLabel(s: Pick<Sponsor, "relationship" | "relationshipOther">): string {
  if (s.relationship === "other" && s.relationshipOther) return s.relationshipOther;
  return hasKey(`giving.relationship.${s.relationship}`) ? t(`giving.relationship.${s.relationship}`) : s.relationship;
}

/** The server's refusal in the reader's language. */
export function givingErrorText(body: { code?: string; error?: string; minPercent?: number }, fallback?: string): string {
  if (body.code && hasKey(`giving.errors.${body.code}`)) return t(`giving.errors.${body.code}`, { percent: body.minPercent ?? "" });
  return fallback ?? body.error ?? t("giving.errors.generic");
}

export const moneyText = (cents: number, currency: string) => formatMoneyCents(cents, currency);
