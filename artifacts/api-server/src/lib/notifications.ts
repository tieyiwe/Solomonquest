import { supabaseAdmin } from "./supabase";
import { sendGenericNotificationEmail } from "./email";
import { logger } from "./logger";
import { localize, recipientLocales, type Locale, type Localized } from "../i18n";
import { mentionsHidden } from "./deletedPrograms";
import { linkWithSchool, notificationSchool } from "./notificationSchool";

type NotificationCategory = "chat" | "assignments" | "grades" | "resources" | "forum" | "applications" | "platform" | "enrollment";

interface NotifyOptions {
  userIds: string[];
  type: string;
  category: NotificationCategory;
  /**
   * Plain text, or a function giving the text in a recipient's language
   * (e.g. `msg("notifications.<event>.title", { name })`). User-written text
   * (message previews, reminder messages) is passed as a plain string.
   */
  title: Localized;
  body: Localized;
  link?: string;
  /** The school it is about (else found from a course in the link: lib/notificationSchool.ts). */
  schoolId?: string | null;
}

const APP_URL = process.env.APP_URL ?? process.env.FRONTEND_URL ?? "https://app.solomonquest.com";

/**
 * Creates an in-app notification row for each recipient (so they see it the
 * moment they're back online / the bell realtime-subscribes to it) and, for
 * anyone who hasn't opted out, also emails them — this is what actually
 * reaches someone whose tab isn't open, unlike the old chat-only-realtime
 * path which silently dropped messages for offline recipients.
 */
export async function notifyUsers({ userIds, type, category, title, body, link: rawLink, schoolId }: NotifyOptions): Promise<void> {
  const uniqueIds = Array.from(new Set(userIds));
  if (uniqueIds.length === 0) return;
  // Nothing about a course of a deleted program (lib/deletedPrograms.ts).
  if (rawLink && (await mentionsHidden([rawLink]))) return;

  const school = await notificationSchool({ schoolId, links: [rawLink] });
  const link = linkWithSchool(rawLink, school?.id) ?? undefined;

  const [{ data: profiles, error }, locales] = await Promise.all([
    supabaseAdmin
      .from("profiles")
      .select("id, first_name, last_name, email, notification_prefs")
      .in("id", uniqueIds),
    recipientLocales(uniqueIds),
  ]);

  if (error) {
    logger.error({ err: error }, "Failed to look up profiles for notifyUsers");
    return;
  }

  // Each text is rendered once per language, not once per person.
  const texts = new Map<Locale, { title: string; body: string }>();
  const textFor = (userId: string) => {
    const locale = locales.get(userId) ?? "en";
    let v = texts.get(locale);
    if (!v) {
      v = { title: localize(title, locale), body: localize(body, locale) };
      texts.set(locale, v);
    }
    return { locale, ...v };
  };

  const rows = uniqueIds.map((userId) => ({
    user_id: userId,
    type,
    title: textFor(userId).title,
    body: textFor(userId).body,
    link: link ?? null,
    metadata: school ? { schoolId: school.id } : {},
    is_read: false,
  }));

  const { error: insertError } = await supabaseAdmin.from("notifications").insert(rows);
  if (insertError) {
    logger.error({ err: insertError }, "Failed to insert notification rows");
  }

  await Promise.all(
    (profiles ?? []).map(async (p) => {
      const prefs = (p.notification_prefs ?? {}) as Record<string, unknown>;
      const emailAllowed = prefs.email !== false && prefs[category] !== false;
      if (!emailAllowed || !p.email) return;

      const recipientName = [p.first_name, p.last_name].filter(Boolean).join(" ");
      const text = textFor(p.id as string);
      try {
        await sendGenericNotificationEmail({
          to: p.email as string,
          recipientName,
          title: text.title,
          body: text.body,
          link,
          appUrl: APP_URL,
          locale: text.locale,
          schoolName: school?.name ?? null,
          schoolLogoUrl: school?.logoUrl ?? null,
        });
      } catch (err) {
        logger.error({ err }, "Failed to send notification email");
      }
    })
  );
}
