import { supabaseAdmin } from "./supabase";
import { logger } from "./logger";
import { storedPathIn, SUBMISSIONS_BUCKET, CHAT_ATTACHMENTS_BUCKET } from "./privateFiles";

/**
 * The files one person uploaded themselves: their profile photo, what they
 * handed in (also the copies kept of deleted work) and what they attached in
 * chat. Deleting an account for good removed every row about them and left
 * these in storage until a super admin ran "unused files" by hand, which
 * nobody is reminded to do: a deleted child's essay and photo stayed.
 *
 * Read BEFORE the account is deleted (afterwards nothing says where they
 * are), removed only AFTER it went. Never stops a delete: what can't be read
 * or removed is logged, and the unused-files tool still finds it.
 */
export interface PersonFiles { folders: { bucket: string; prefix: string }[]; files: { bucket: string; path: string }[] }

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function filesOfPerson(userId: string): Promise<PersonFiles> {
  const found: PersonFiles = { folders: [], files: [] };
  if (!UUID_RE.test(userId)) return found;
  found.folders.push({ bucket: "school-assets", prefix: `avatars/${userId}` });
  try {
    const [handedIn, kept, chat] = await Promise.all([
      supabaseAdmin.from("submissions").select("assignment_id").eq("student_id", userId),
      supabaseAdmin.from("deleted_graded_work_students").select("work_id").eq("student_id", userId),
      supabaseAdmin.from("chat_messages").select("channel_id, attachment_url").eq("sender_id", userId).not("attachment_url", "is", null),
    ]);
    const assignments = new Set<string>();
    for (const s of handedIn.data ?? []) if (typeof s.assignment_id === "string") assignments.add(s.assignment_id);
    const works = [...new Set((kept.data ?? []).map((k) => k.work_id as string))];
    for (let i = 0; i < works.length; i += 100) {
      const { data } = await supabaseAdmin.from("deleted_graded_work").select("item_id").eq("kind", "assignment").in("id", works.slice(i, i + 100));
      for (const w of data ?? []) if (typeof w.item_id === "string") assignments.add(w.item_id);
    }
    // Everything handed in to one assignment by one student lives under "<assignmentId>/<studentId>/".
    for (const a of assignments) if (UUID_RE.test(a)) found.folders.push({ bucket: SUBMISSIONS_BUCKET, prefix: `${a}/${userId}` });
    for (const m of chat.data ?? []) {
      const path = storedPathIn(m.attachment_url, CHAT_ATTACHMENTS_BUCKET, `${String(m.channel_id)}/`);
      if (path) found.files.push({ bucket: CHAT_ATTACHMENTS_BUCKET, path });
    }
    const failed = handedIn.error ?? kept.error ?? chat.error;
    if (failed) logger.warn({ err: failed.message, userId }, "[delete] some of the person's files could not be looked up; the unused-files tool will find them");
  } catch (err) {
    logger.warn({ err: (err as Error)?.message, userId }, "[delete] the person's files could not be looked up; the unused-files tool will find them");
  }
  return found;
}

export async function removePersonFiles(found: PersonFiles, userId: string): Promise<void> {
  const byBucket = new Map<string, string[]>();
  const add = (bucket: string, path: string) => byBucket.set(bucket, [...(byBucket.get(bucket) ?? []), path]);
  try {
    for (const f of found.files) add(f.bucket, f.path);
    for (const folder of found.folders) {
      const { data, error } = await supabaseAdmin.storage.from(folder.bucket).list(folder.prefix, { limit: 1000 });
      if (error) throw new Error(error.message);
      // A folder inside has no id; only files are removed.
      for (const f of data ?? []) if (f.id !== null) add(folder.bucket, `${folder.prefix}/${f.name}`);
    }
    for (const [bucket, paths] of byBucket) {
      for (let i = 0; i < paths.length; i += 100) {
        const { error } = await supabaseAdmin.storage.from(bucket).remove(paths.slice(i, i + 100));
        if (error) throw new Error(error.message);
      }
    }
  } catch (err) {
    logger.warn({ err: (err as Error)?.message, userId }, "[delete] the person's files could not all be removed; the unused-files tool will find them");
  }
}
