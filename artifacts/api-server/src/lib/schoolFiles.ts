import { supabaseAdmin } from "./supabase";
import { logger } from "./logger";
import { findOrphanFiles, removeFiles } from "./storageOrphans";

/**
 * The files of a school that is deleted for good: what students handed in,
 * what was attached in chat, the courses' files and the school's own images.
 * Only the logo went with it; the children's work and photos stayed in
 * storage until a super admin ran "unused files" by hand.
 *
 * Read BEFORE the purge (afterwards nothing says which folders were the
 * school's), removed AFTER it, and only files that no row of any school
 * refers to any more. Never stops a delete: what can't be found or removed is
 * logged, and the unused-files tool still lists it.
 */
export type SchoolFolders = string[];

type Page = { data: { id?: unknown; item_id?: unknown }[] | null; error: { message: string } | null };

export async function foldersOfSchool(schoolId: string): Promise<SchoolFolders> {
  const folders = [`school-assets/school-logos/${schoolId}/`];
  const ids = async (what: PromiseLike<Page>, key: "id" | "item_id" = "id"): Promise<string[]> => {
    const { data, error } = await what;
    if (error) {
      logger.warn({ err: error.message, schoolId }, "[delete] some of the school's files could not be looked up; the unused-files tool will find them");
      return [];
    }
    return (data ?? []).map((r) => r[key]).filter((v): v is string => typeof v === "string");
  };
  const [courses, channels, kept] = await Promise.all([
    ids(supabaseAdmin.from("courses").select("id").eq("school_id", schoolId)),
    ids(supabaseAdmin.from("chat_channels").select("id").eq("school_id", schoolId)),
    // Work deleted in the past year, whose copies go with the school too.
    ids(supabaseAdmin.from("deleted_graded_work").select("id, item_id").eq("school_id", schoolId).eq("kind", "assignment"), "item_id"),
  ]);
  const work = courses.length ? await ids(supabaseAdmin.from("assignments").select("id").in("course_id", courses)) : [];
  folders.push(
    ...courses.map((id) => `course-resources/courses/${id}/`),
    ...channels.map((id) => `chat-attachments/${id}/`),
    ...[...work, ...kept].map((id) => `submission-files/${id}/`)
  );
  return folders;
}

export async function removeSchoolFiles(folders: SchoolFolders, schoolId: string): Promise<void> {
  try {
    const mine = new Set(folders);
    const depth = Math.max(...folders.map((f) => f.split("/").length));
    const inMine = (path: string) => {
      const parts = path.split("/");
      for (let n = 1; n < Math.min(depth, parts.length); n++) if (mine.has(`${parts.slice(0, n + 1).join("/")}/`)) return true;
      return false;
    };
    const found = await findOrphanFiles(1, 100_000);
    if (!found.ok) throw new Error(found.error);
    const done = await removeFiles(found.files.filter((f) => inMine(`${f.bucket}/${f.name}`)));
    if (done.failed.length) throw new Error(done.failed[0].error);
    logger.info({ schoolId, files: done.removed }, "[delete] the school's files were removed");
  } catch (err) {
    logger.warn({ err: (err as Error)?.message, schoolId }, "[delete] the school's files could not all be removed; the unused-files tool will find them");
  }
}
