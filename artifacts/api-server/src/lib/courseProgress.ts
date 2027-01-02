import { must, notThere } from "./must";
import { supabaseAdmin } from "./supabase";
import { isMissingLengthColumn, lengthMissing } from "./videoLength";

/**
 * Course modules / lessons structure, prerequisite locks and per-student
 * completion (tables in course-modules.sql).
 *
 * An item counts toward progress when the student can see it: its module
 * is published and the item itself is published (lesson.is_published,
 * assignment.is_published, quiz.is_published). Completion:
 *   lesson      a lesson_completions row ("Mark complete" / video watched)
 *   assignment  a submissions row with status submitted or graded
 *   quiz        a quiz_attempts row with status submitted or graded
 *
 * Public entry points (used by routes/course-modules.ts and meant for
 * reuse by certificates / at-risk reporting):
 *   getCourseProgress(studentId, courseId)
 *   getCourseProgressForStudents(courseId, studentIds)
 *   getStudentCourseState(courseId, studentId)
 *   getItemLockForStudent(courseId, studentId, target)
 */

export type ModuleItemType = "lesson" | "assignment" | "quiz";
export type PrerequisiteMode = "none" | "previous" | "module";

export interface CourseProgress {
  /** 0–100, rounded. 0 when the course has no visible items. */
  percent: number;
  completedItems: number;
  totalItems: number;
  /** ISO timestamp of the last item completed, once every item is complete; else null. */
  completedAt: string | null;
}

export interface StructureItem {
  id: string;
  moduleId: string;
  itemType: ModuleItemType;
  /** lesson / assignment / quiz id the item points at */
  targetId: string;
  lessonId: string | null;
  assignmentId: string | null;
  quizId: string | null;
  position: number;
  isSequential: boolean;
  title: string;
  /** Whether the target itself is published (lesson / assignment / quiz). */
  isPublished: boolean;
  dueDate: string | null;
  /** Start date of an assignment / quiz (assignment-start-dates.sql); null = open. */
  availableFrom: string | null;
  /** lesson only */
  hasVideo: boolean;
  requireVideoWatch: boolean;
  /** The teacher should say how long the video is (lib/videoLength.ts). */
  videoLengthMissing: boolean;
}

export interface StructureModule {
  id: string;
  courseId: string;
  title: string;
  description: string | null;
  position: number;
  isPublished: boolean;
  prerequisiteMode: PrerequisiteMode;
  prerequisiteModuleId: string | null;
  items: StructureItem[];
}

export interface ItemState extends StructureItem {
  completed: boolean;
  completedAt: string | null;
  locked: boolean;
  lockReason: string | null;
  /** The title the student must finish first (for a translated reason). */
  lockTitle: string | null;
  /** Set when the item is locked only because its start date hasn't come. */
  opensAt: string | null;
}

export interface ModuleState extends Omit<StructureModule, "items"> {
  items: ItemState[];
  completed: boolean;
  locked: boolean;
  lockReason: string | null;
  lockTitle: string | null;
  completedItems: number;
  totalItems: number;
}

export interface StudentCourseState {
  modules: ModuleState[];
  progress: CourseProgress;
}

/** completion timestamps keyed by "<type>:<targetId>" */
type CompletionMap = Map<string, string>;

const key = (type: ModuleItemType, id: string) => `${type}:${id}`;

/**
 * Loads a course's modules and items (ordered), with each item's title and
 * published state resolved from its lesson / assignment / quiz. With
 * visibleOnly, drops unpublished modules and unpublished items — what a
 * student sees and what progress is computed over.
 */
export async function loadCourseStructure(
  courseId: string,
  opts: { visibleOnly: boolean }
): Promise<StructureModule[]> {
  const { data: moduleRows, error: modErr } = await supabaseAdmin
    .from("course_modules")
    .select("id, course_id, title, description, position, is_published, prerequisite_mode, prerequisite_module_id, created_at")
    .eq("course_id", courseId)
    .order("position", { ascending: true })
    .order("created_at", { ascending: true });
  must({ data: null, error: modErr });

  const modules = (moduleRows ?? []).filter((m) => !opts.visibleOnly || m.is_published === true);
  if (modules.length === 0) return [];

  const { data: itemRows, error: itemErr } = await supabaseAdmin
    .from("course_module_items")
    .select("id, module_id, item_type, lesson_id, assignment_id, quiz_id, position, is_sequential, created_at")
    .eq("course_id", courseId)
    .order("position", { ascending: true })
    .order("created_at", { ascending: true });
  must({ data: null, error: itemErr });

  const items = itemRows ?? [];
  const lessonIds = items.filter((i) => i.lesson_id).map((i) => i.lesson_id as string);
  const assignmentIds = items.filter((i) => i.assignment_id).map((i) => i.assignment_id as string);
  const quizIds = items.filter((i) => i.quiz_id).map((i) => i.quiz_id as string);

  const [lessonsRes, assignmentsRes, quizzesRes] = await Promise.all([
    lessonIds.length
      ? lessonRows(lessonIds)
      : Promise.resolve({ data: [] as Record<string, unknown>[], error: null }),
    assignmentIds.length
      // "*": available_from only exists once assignment-start-dates.sql ran.
      ? supabaseAdmin.from("assignments").select("*").in("id", assignmentIds)
      : Promise.resolve({ data: [] as Record<string, unknown>[], error: null }),
    quizIds.length
      ? supabaseAdmin.from("quizzes").select("*").in("id", quizIds)
      : Promise.resolve({ data: [] as Record<string, unknown>[], error: null }),
  ]);

  // An item whose lesson can't be read isn't gone: left out, the course looked
  // finished (a certificate was made) and what waits for it was open.
  for (const r of [lessonsRes, assignmentsRes, quizzesRes]) must({ data: null, error: r.error });

  const lessonById = new Map((lessonsRes.data ?? []).map((r) => [r.id as string, r as Record<string, unknown>]));
  const assignmentById = new Map((assignmentsRes.data ?? []).map((r) => [r.id as string, r as Record<string, unknown>]));
  const quizById = new Map((quizzesRes.data ?? []).map((r) => [r.id as string, r as Record<string, unknown>]));

  const itemsByModule = new Map<string, StructureItem[]>();
  for (const i of items) {
    const type = i.item_type as ModuleItemType;
    const targetId = (i.lesson_id ?? i.assignment_id ?? i.quiz_id) as string;
    const target =
      type === "lesson" ? lessonById.get(targetId) : type === "assignment" ? assignmentById.get(targetId) : quizById.get(targetId);
    if (!target) continue; // dangling reference
    const isPublished = target.is_published === true;
    if (opts.visibleOnly && !isPublished) continue;
    const list = itemsByModule.get(i.module_id as string) ?? [];
    list.push({
      id: i.id as string,
      moduleId: i.module_id as string,
      itemType: type,
      targetId,
      lessonId: (i.lesson_id as string | null) ?? null,
      assignmentId: (i.assignment_id as string | null) ?? null,
      quizId: (i.quiz_id as string | null) ?? null,
      position: (i.position as number) ?? 0,
      isSequential: i.is_sequential === true,
      title: (target.title as string) ?? "Untitled",
      isPublished,
      dueDate: (target.due_date as string | null | undefined) ?? null,
      availableFrom: type === "lesson" ? null : ((target.available_from as string | null | undefined) ?? null),
      hasVideo: type === "lesson" && !!target.video_url,
      requireVideoWatch: type === "lesson" && target.require_video_watch === true,
      videoLengthMissing: type !== "quiz" && lengthMissing(type === "lesson" ? "course_lessons" : "assignments", target),
    });
    itemsByModule.set(i.module_id as string, list);
  }

  return modules.map((m) => ({
    id: m.id as string,
    courseId: m.course_id as string,
    title: m.title as string,
    description: (m.description as string | null) ?? null,
    position: (m.position as number) ?? 0,
    isPublished: m.is_published === true,
    prerequisiteMode: ((m.prerequisite_mode as PrerequisiteMode) ?? "none"),
    prerequisiteModuleId: (m.prerequisite_module_id as string | null) ?? null,
    items: itemsByModule.get(m.id as string) ?? [],
  }));
}

/** What the outline says of its lessons. The length's column is there once waiting-quizzes-and-video-length.sql has run. */
async function lessonRows(ids: string[]): Promise<{ data: Record<string, unknown>[] | null; error: { message: string } | null }> {
  const columns = "id, title, is_published, video_url, require_video_watch";
  const withLength = await supabaseAdmin.from("course_lessons").select(`${columns}, video_duration_seconds`).in("id", ids);
  return isMissingLengthColumn(withLength.error) ? supabaseAdmin.from("course_lessons").select(columns).in("id", ids) : withLength;
}

/** Completion timestamps for many students over one course's structure. */
async function loadCompletions(
  courseId: string,
  modules: StructureModule[],
  studentIds: string[]
): Promise<Map<string, CompletionMap>> {
  const byStudent = new Map<string, CompletionMap>();
  for (const s of studentIds) byStudent.set(s, new Map());
  if (studentIds.length === 0) return byStudent;

  const all = modules.flatMap((m) => m.items);
  const assignmentIds = all.filter((i) => i.itemType === "assignment").map((i) => i.targetId);
  const quizIds = all.filter((i) => i.itemType === "quiz").map((i) => i.targetId);
  const hasLessons = all.some((i) => i.itemType === "lesson");

  const [lessonRes, subRes, attemptRes] = await Promise.all([
    hasLessons
      ? supabaseAdmin
          .from("lesson_completions")
          .select("lesson_id, student_id, completed_at")
          .eq("course_id", courseId)
          .in("student_id", studentIds)
      : Promise.resolve({ data: [] as Record<string, unknown>[], error: null }),
    assignmentIds.length
      ? supabaseAdmin
          .from("submissions")
          .select("assignment_id, student_id, submitted_at, status")
          .in("assignment_id", assignmentIds)
          .in("student_id", studentIds)
          .in("status", ["submitted", "graded"])
      : Promise.resolve({ data: [] as Record<string, unknown>[], error: null }),
    quizIds.length
      ? supabaseAdmin
          .from("quiz_attempts")
          .select("quiz_id, student_id, submitted_at, status")
          .in("quiz_id", quizIds)
          .in("student_id", studentIds)
          .in("status", ["submitted", "graded"])
      : Promise.resolve({ data: [] as Record<string, unknown>[], error: null }),
  ]);
  must({ data: null, error: lessonRes.error });
  must({ data: null, error: subRes.error });
  must({ data: null, error: attemptRes.error });

  const put = (studentId: string, k: string, at: unknown) => {
    const map = byStudent.get(studentId);
    if (!map) return;
    const ts = typeof at === "string" && at ? at : new Date(0).toISOString();
    const prev = map.get(k);
    // Earliest completion wins (first submission / first finished attempt).
    if (!prev || ts < prev) map.set(k, ts);
  };
  for (const r of lessonRes.data ?? []) put(r.student_id as string, key("lesson", r.lesson_id as string), r.completed_at);
  for (const r of subRes.data ?? []) put(r.student_id as string, key("assignment", r.assignment_id as string), r.submitted_at);
  for (const r of attemptRes.data ?? []) put(r.student_id as string, key("quiz", r.quiz_id as string), r.submitted_at);
  return byStudent;
}

/**
 * The modules whose prerequisites lead back to themselves (A after B, B after
 * A, or longer; "previous" follows the given order): nobody could open them.
 */
export function cyclicModules(modules: { id: string; prerequisiteMode: PrerequisiteMode; prerequisiteModuleId: string | null }[]): Set<string> {
  const before = new Map<string, string>();
  modules.forEach((m, i) => {
    const p = m.prerequisiteMode === "previous" ? modules[i - 1]?.id : m.prerequisiteMode === "module" ? m.prerequisiteModuleId : null;
    if (p) before.set(m.id, p);
  });
  const out = new Set<string>();
  for (const m of modules) {
    let at = before.get(m.id);
    for (let step = 0; at && step <= modules.length; step++) {
      if (at === m.id) { out.add(m.id); break; }
      at = before.get(at);
    }
  }
  return out;
}

/** Pure: applies completions + prerequisite rules to a visible structure. */
export function computeStudentState(
  modules: StructureModule[],
  completions: CompletionMap,
  now: number = Date.now()
): StudentCourseState {
  const states: ModuleState[] = [];
  const completeById = new Map<string, boolean>();
  const titleById = new Map(modules.map((m) => [m.id, m.title]));
  let total = 0;
  let done = 0;
  let lastAt: string | null = null;
  const inCycle = cyclicModules(modules);

  modules.forEach((m, idx) => {
    let locked = false;
    let lockReason: string | null = null;
    let lockTitle: string | null = null;
    if (m.prerequisiteMode === "previous" && idx > 0) {
      const prev = modules[idx - 1];
      if (!completeById.get(prev.id)) {
        locked = true;
        lockReason = `Complete “${prev.title}” to unlock this module`;
        lockTitle = prev.title;
      }
    } else if (
      m.prerequisiteMode === "module" && m.prerequisiteModuleId && m.prerequisiteModuleId !== m.id &&
      // Waiting for a later module that (in the end) waits for this one: both
      // stayed locked for good. New ones are refused; reordering, hiding or
      // deleting a module can still make one, so it isn't enforced here.
      !(inCycle.has(m.id) && !completeById.has(m.prerequisiteModuleId))
    ) {
      // Only enforce prerequisites the student can actually see/complete.
      if (titleById.has(m.prerequisiteModuleId)) {
        const prereqDone =
          completeById.get(m.prerequisiteModuleId) ??
          // prerequisite placed later in the order: evaluate its items directly
          (modules.find((x) => x.id === m.prerequisiteModuleId)?.items ?? []).every((i) =>
            completions.has(key(i.itemType, i.targetId))
          );
        if (!prereqDone) {
          locked = true;
          lockReason = `Complete “${titleById.get(m.prerequisiteModuleId)}” to unlock this module`;
          lockTitle = titleById.get(m.prerequisiteModuleId) ?? null;
        }
      }
    }

    const items: ItemState[] = [];
    let prevItem: ItemState | null = null;
    for (const item of m.items) {
      const completedAt = completions.get(key(item.itemType, item.targetId)) ?? null;
      const completed = completedAt !== null;
      let itemLocked = false;
      let itemReason: string | null = null;
      let itemLockTitle: string | null = null;
      let opensAt: string | null = null;
      // A start date still in the future: locked until then, whatever the
      // prerequisites say (and items after it in a sequence wait for it).
      const notOpen = !!item.availableFrom && Date.parse(item.availableFrom) > now;
      if (!completed) {
        if (locked) {
          itemLocked = true;
          itemReason = lockReason;
          itemLockTitle = lockTitle;
        } else if (notOpen) {
          itemLocked = true;
          itemReason = `Opens ${new Date(item.availableFrom as string).toISOString()}`;
          opensAt = item.availableFrom;
        } else if (item.isSequential && prevItem && !prevItem.completed) {
          itemLocked = true;
          itemReason = `Complete “${prevItem.title}” first`;
          itemLockTitle = prevItem.title;
        }
      }
      const s: ItemState = { ...item, completed, completedAt, locked: itemLocked, lockReason: itemReason, lockTitle: itemLockTitle, opensAt };
      items.push(s);
      prevItem = s;
      total += 1;
      if (completed) {
        done += 1;
        if (!lastAt || completedAt! > lastAt) lastAt = completedAt;
      }
    }

    // Nothing to do in it yet, but itself locked: not done, or the module
    // after it ("previous") would open before the ones they both wait for.
    const moduleDone = items.every((i) => i.completed) && !(locked && items.length === 0);
    completeById.set(m.id, moduleDone);
    states.push({
      ...m,
      items,
      completed: moduleDone,
      locked,
      lockReason,
      lockTitle,
      completedItems: items.filter((i) => i.completed).length,
      totalItems: items.length,
    });
  });

  return {
    modules: states,
    progress: {
      percent: total > 0 ? Math.round((done / total) * 100) : 0,
      completedItems: done,
      totalItems: total,
      completedAt: total > 0 && done === total ? lastAt : null,
    },
  };
}

/** Full per-student view of a course: modules, items, completion and locks. */
export async function getStudentCourseState(courseId: string, studentId: string): Promise<StudentCourseState> {
  const modules = await loadCourseStructure(courseId, { visibleOnly: true });
  const completions = await loadCompletions(courseId, modules, [studentId]);
  return computeStudentState(modules, completions.get(studentId) ?? new Map());
}

/**
 * Course completion for one student.
 * Does NOT check enrollment or caller permissions — the caller must.
 */
export async function getCourseProgress(studentId: string, courseId: string): Promise<CourseProgress> {
  return (await getStudentCourseState(courseId, studentId)).progress;
}

/** Batched course completion for many students (one structure load). */
export async function getCourseProgressForStudents(
  courseId: string,
  studentIds: string[]
): Promise<Map<string, CourseProgress>> {
  const modules = await loadCourseStructure(courseId, { visibleOnly: true });
  const completions = await loadCompletions(courseId, modules, studentIds);
  const out = new Map<string, CourseProgress>();
  for (const s of studentIds) out.set(s, computeStudentState(modules, completions.get(s) ?? new Map()).progress);
  return out;
}

/**
 * Lock check for one lesson / assignment / quiz. Returns null when the
 * target isn't placed in any visible module (so it isn't gated at all),
 * otherwise whether it's locked for this student and why.
 */
export async function getItemLockForStudent(
  courseId: string,
  studentId: string,
  target: { type: ModuleItemType; id: string }
): Promise<{ locked: boolean; reason: string | null; item: ItemState; state: StudentCourseState } | null> {
  const state = await getStudentCourseState(courseId, studentId);
  for (const m of state.modules) {
    for (const i of m.items) {
      if (i.itemType === target.type && i.targetId === target.id) {
        return { locked: i.locked, reason: i.lockReason, item: i, state };
      }
    }
  }
  return null;
}

/**
 * Guard for existing assignment / quiz routes: returns an error message
 * when the target sits in a module item that is locked for this student,
 * else null. Open while course-modules.sql isn't run (there are no modules);
 * any other lookup error is thrown, or a locked quiz opened when it failed.
 */
export async function lockedItemError(
  courseId: string,
  studentId: string,
  target: { type: ModuleItemType; id: string }
): Promise<string | null> {
  try {
    const lock = await getItemLockForStudent(courseId, studentId, target);
    return lock?.locked ? lock.reason ?? "This item is locked" : null;
  } catch (err) {
    if (notThere((err as { dbCode?: string }).dbCode)) return null;
    throw err;
  }
}

/**
 * Which of these assignments (or quizzes) wait for something else in their
 * course for this student, with what they wait for. For lists: only courses
 * that have one of them in a module are worked out. Not opened yet (a start
 * date) isn't here: isNotOpenYet() says that. Open while course-modules.sql
 * isn't run; any other failed lookup is thrown, never "nothing is locked".
 */
export async function lockedItems(studentId: string, type: "assignment" | "quiz", ids: string[]): Promise<Map<string, ItemState>> {
  const out = new Map<string, ItemState>();
  if (ids.length === 0) return out;
  try {
    const column = type === "assignment" ? "assignment_id" : "quiz_id";
    const placed = must(await supabaseAdmin.from("course_module_items").select("course_id").in(column, ids));
    const wanted = new Set(ids);
    const states = await Promise.all([...new Set((placed ?? []).map((r) => r.course_id as string))].map((c) => getStudentCourseState(c, studentId)));
    for (const i of states.flatMap((s) => s.modules).flatMap((m) => m.items)) {
      if (i.itemType === type && i.locked && !i.opensAt && wanted.has(i.targetId)) out.set(i.targetId, i);
    }
  } catch (err) {
    if (!notThere((err as { dbCode?: string }).dbCode)) throw err;
  }
  return out;
}
