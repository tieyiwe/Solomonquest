/**
 * A half-filled form when the account's school is changed somewhere else.
 *
 * Another tab (or the phone) moves the account to another school, and this
 * tab starts over there (lib/activeSchool.ts): what somebody was typing went
 * with it. Now it is kept on this device for the school it was written in and
 * goes back into the same form when they are in that school again.
 *
 *  - Which fields: those the person changed themselves (typed in, picked,
 *    ticked) and hadn't sent. Never passwords, one-time codes, card details,
 *    files, search boxes, nor what has a keeper of its own (`data-not-kept`:
 *    chat, a quiz, an assignment's answer).
 *  - Where: localStorage, under the account AND the school. Nobody else sees
 *    it and the other school's pages never read it. lib/deviceDrafts.ts takes
 *    it away when nobody is signed in here any more; after a week it goes too.
 *  - Back in: only into the same form about the same thing (page, title, the
 *    row it stands in, and the values the form had before), and only over a
 *    value that is still what it was. What doesn't fit is shown, not lost.
 *  - It never sends anything. A switch that saves by itself is not kept:
 *    flipping it again would be sending.
 *
 * Works on the page's own fields, so every form has it without knowing.
 */
import { getExpectedSchool, onLeavingSchool } from "@/lib/activeSchool";
import { KEPT_FORMS } from "@/lib/deviceDrafts";
import { getImpersonationTarget } from "@/lib/impersonation";
import { isHelping } from "@/lib/helpSession";
import { isViewOnly } from "@/lib/viewOnly";

type Kind = "text" | "select" | "tick" | "pick";
interface KeptField {
  /** What the field is called in the page's code. */
  sign: string;
  /** The words of the row or card it stands in, when the form has several like it. */
  row: string;
  kind: Kind;
  before: string;
  value: string;
  /** Its name on the page, to show it by. */
  label: string;
}
export interface KeptForm {
  id: string;
  /** Page address (within the app). */
  path: string;
  page: string;
  title: string;
  /** What the other fields said: another person's form has the same fields. */
  others: [string, string][];
  fields: KeptField[];
  at: number;
}
export const KEPT_FORMS_EVENT = "sq:kept-forms";
export interface KeptFormsNews {
  what: "waiting" | "back" | "left-over";
  form: KeptForm;
}

const WEEK_MS = 7 * 86_400_000;
const MOST_FORMS = 8;
const MOST_TEXT = 200_000;
const FIELDS = "input, textarea, select, [role=switch], [role=checkbox], [role=radio], [role=combobox]";
const GROUPS = "form, [role=dialog], [role=alertdialog], .bg-card, main";
const BASE = import.meta.env.BASE_URL.replace(/\/$/, "");
const NEVER_TYPES = /^(password|file|hidden|submit|button|reset|image|search|range)$/;
const NEVER_NAMES = /passw|(^|[^a-z])(pwd|pin|cvc|cvv|otp|iban)([^a-z]|$)|card.?num|secret|one-time|help-code|(^|[^a-z])(search|filter)/i;
/** Requests a page makes by itself, or that only try something out: nothing was sent with them. */
const NOT_SENDING = /\/(online|presence|heartbeat|usage|notifications|push|preview|validate|check|suggest|translate|typing|screen|auth|rum|client-errors|activity-log|send-code|seen|read|read-all|active-school|active-role|watch-progress|end-views)(\/|\?|$)/;

type Field = HTMLElement;
interface Group {
  id: string;
  el: Element;
  path: string;
  before: Map<Field, string>;
  touched: Set<Field>;
}
const groups = new Set<Group>();
let last: { el: Element; group: Group | null; home: Element | null; pressed: boolean; at: number } | null = null;
const wasSecret = new WeakSet<Element>();

const herePath = () => {
  const p = window.location.pathname;
  return BASE && p.startsWith(BASE) ? p.slice(BASE.length) || "/" : p;
};
const squeeze = (s: string | null | undefined) => (s ?? "").replace(/\s+/g, " ").trim();
const kindOf = (el: Field): Kind => {
  const role = el.getAttribute("role");
  if (el instanceof HTMLTextAreaElement) return "text";
  if (el instanceof HTMLSelectElement) return "select";
  if (el instanceof HTMLInputElement) return el.type === "checkbox" || el.type === "radio" ? "tick" : "text";
  return role === "combobox" ? "pick" : "tick";
};
const valueOf = (el: Field): string => {
  const kind = kindOf(el);
  if (kind === "text" || kind === "select") return (el as HTMLInputElement).value;
  if (kind === "pick") return squeeze(el.textContent);
  return el instanceof HTMLInputElement ? String(el.checked) : String(el.getAttribute("aria-checked") === "true");
};

function mayKeep(el: Field): boolean {
  if (el.closest("[data-not-kept], [aria-hidden=true]")) return false;
  if (!(el instanceof HTMLInputElement)) return !(el instanceof HTMLTextAreaElement) || !NEVER_NAMES.test(`${el.name} ${el.id}`);
  if (el.type === "password") wasSecret.add(el);
  const auto = el.getAttribute("autocomplete") ?? "";
  if (wasSecret.has(el) || NEVER_TYPES.test(el.type) || el.readOnly || /^(searchbox|combobox)$/.test(el.getAttribute("role") ?? "")) return false;
  if (/password|one-time-code|^cc-/.test(auto) || NEVER_NAMES.test(`${el.name} ${el.id} ${el.dataset.testid ?? ""}`)) return false;
  // A search box in any language: the magnifying glass beside it.
  return !el.parentElement?.querySelector(":scope > svg.lucide-search");
}

/** Its name on the page. */
function labelOf(el: Field): string {
  const by = el.getAttribute("aria-labelledby");
  const words =
    squeeze(by && by.split(/\s+/).map((id) => document.getElementById(id)?.textContent ?? "").join(" ")) ||
    squeeze(el.getAttribute("aria-label")) ||
    squeeze((el as HTMLInputElement).labels?.[0]?.textContent) ||
    squeeze(el.id && document.querySelector(`label[for="${CSS.escape(el.id)}"]`)?.textContent) ||
    squeeze(el.parentElement?.querySelector("label")?.textContent) ||
    squeeze(el.getAttribute("placeholder"));
  return words.slice(0, 80);
}
/** What tells this field from the form's others, the same each time the form is opened. */
function signOf(el: Field): string {
  const steady = (s: string | null | undefined) => (s && !/^(:r|«|radix-|_r_)|:r\w+:/.test(s) ? s : "");
  return [el.tagName, (el as HTMLInputElement).type ?? "", el.getAttribute("role") ?? "", steady(el.id), el.getAttribute("name") ?? "", el.dataset.testid ?? "", el.getAttribute("placeholder") ?? "", labelOf(el), el instanceof HTMLInputElement && el.type === "radio" ? el.value : el.getAttribute("role") === "radio" ? el.getAttribute("value") ?? "" : ""].join("|");
}
const fieldsOf = (group: Element) => ([...group.querySelectorAll<Field>(FIELDS)]).filter((el) => groupOf(el) === group && mayKeep(el));
// From its parent: a field has a card's background itself.
const groupOf = (el: Element): Element | null => el.parentElement?.closest(GROUPS) ?? null;
/** Words on the page, without what is written in its fields. */
function wordsOf(el: Element): string {
  const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let s = "";
  for (let n = walk.nextNode(); n && s.length < 400; n = walk.nextNode()) if (!(n.parentElement?.closest("textarea, select, [role=combobox]"))) s += " " + n.textContent;
  return squeeze(s);
}
function titleOf(group: Element): string {
  const dialog = group.closest("[role=dialog], [role=alertdialog]");
  const by = dialog?.getAttribute("aria-labelledby");
  const about = dialog?.getAttribute("aria-describedby");
  const own = squeeze(group.querySelector("h1, h2, h3, h4, [data-slot=card-title]")?.textContent);
  return [by && document.getElementById(by)?.textContent, about && document.getElementById(about)?.textContent, own].map((x) => squeeze(x || "")).join(" / ");
}
/** The row (or card) this field stands in, when the form has more than one field of the kind. */
function rowOf(el: Field, sign: string, all: [Field, string][]): string {
  const same = all.filter(([o, s]) => o !== el && s === sign).map(([o]) => o);
  if (!same.length) return "";
  let row: Element = el;
  while (row.parentElement && !same.some((o) => row.parentElement!.contains(o))) row = row.parentElement;
  return wordsOf(row) || `#${[...(row.parentElement?.children ?? [])].indexOf(row)}/${same.length}`;
}

// ── while the person works ───────────────────────────────────────────────────

/** Nothing is kept from a look through somebody else's eyes, nor for somebody in no school. */
function owner(): { userId: string; schoolId: string; role: string | null } | null {
  const e = getExpectedSchool();
  return e?.schoolId && !getImpersonationTarget() && !isHelping() && !isViewOnly() ? { userId: e.userId, schoolId: e.schoolId, role: e.role } : null;
}

const follow = (el: Element): Group | null => followGroup(groupOf(el));
function followGroup(at: Element | null): Group | null {
  if (!at) return null;
  for (const g of groups) {
    if (!g.el.isConnected) groups.delete(g);
    else if (g.el === at && g.path === herePath()) return g;
    else if (g.el === at) groups.delete(g); // the page went on to something else around it
  }
  const g: Group = { id: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`, el: at, path: herePath(), before: new Map(), touched: new Set() };
  for (const f of fieldsOf(at)) g.before.set(f, valueOf(f));
  groups.add(g);
  return g;
}

/** Fields that came later (a choice opened more of them) start from what they say now. */
function note(g: Group, el: Field, before: string): void {
  if (!g.before.has(el)) g.before.set(el, before);
  g.touched.add(el);
}

let atFocus: { el: Field; value: string } | null = null;
function onFocus(e: Event): void {
  const el = (e.target as Element | null)?.closest?.<Field>(FIELDS);
  if (!el || !mayKeep(el)) return;
  atFocus = { el, value: valueOf(el) };
  const g = follow(el);
  // Until something of it is touched, the form may still be loading what it says.
  if (g && !g.touched.size) for (const f of fieldsOf(g.el)) g.before.set(f, valueOf(f));
}
function onInput(e: Event): void {
  const el = e.target as Field;
  if (!e.isTrusted || !el.matches?.(FIELDS) || !mayKeep(el) || kindOf(el) === "tick") return;
  const g = follow(el);
  if (!g) return;
  note(g, el, atFocus?.el === el ? atFocus.value : "");
  last = { el, group: g, home: null, pressed: false, at: Date.now() };
}
function onPress(e: Event): void {
  if (!e.isTrusted) return;
  const key = e instanceof KeyboardEvent ? e.key : null;
  if (key !== null && key !== "Enter" && key !== " " && !key.startsWith("Arrow")) return;
  const at = e.target as Element | null;
  const el = at?.closest?.<Field>("[role=switch], [role=checkbox], [role=radio], [role=combobox], input[type=checkbox], input[type=radio]");
  if (el && mayKeep(el)) {
    const g = follow(el);
    if (!g) return;
    // By the time a plain checkbox's click is heard it has changed already.
    const flipped = e.type === "click" && el instanceof HTMLInputElement;
    if (!g.touched.has(el)) note(g, el, flipped ? String(!(el as HTMLInputElement).checked) : valueOf(el));
    // One of a set: what was on goes off.
    if (el.getAttribute("role") === "radio") for (const o of el.closest("[role=radiogroup]")?.querySelectorAll<Field>("[role=radio]") ?? []) if (!g.before.has(o)) g.before.set(o, valueOf(o));
    last = { el, group: g, home: null, pressed: false, at: Date.now() };
    return;
  }
  // The list of a picker lies outside the form: still the same choice.
  if (at?.closest?.("[role=listbox], [role=option]")) return;
  if (key === null || key === "Enter") {
    last = at ? { el: at, group: null, home: at.closest("form, [role=dialog], [role=alertdialog]") ?? groupOf(at), pressed: true, at: Date.now() } : null;
  }
}

/** Every way a typed value may stand in what is sent. */
const waysToSay = (v: string) => {
  const s = v.trim();
  const n = Number(s.replace(",", "."));
  return [JSON.stringify(s).slice(1, -1), ...(s && Number.isFinite(n) ? [String(n), String(Math.round(n * 100))] : [])];
};
function sentWith(body: string): Group[] {
  const out: Group[] = [];
  for (const g of groups) {
    if (!g.touched.size) continue;
    // The button of the form it stands in (a page's own button says little about its cards).
    if (last?.pressed && last.home && Date.now() - last.at < 3000 && (last.home === g.el || (!last.home.matches("main") && last.home.contains(g.el)))) {
      out.push(g);
      continue;
    }
    const typed = [...g.touched].filter((el) => kindOf(el) === "text").map(valueOf).filter((v) => v.trim());
    const long = typed.filter((v) => v.trim().length >= 4);
    const has = (v: string) => waysToSay(v).some((w) => body.includes(w));
    if (long.length ? long.some(has) : typed.length > 0 && typed.every(has)) out.push(g);
  }
  return out;
}
function forgetSent(g: Group): void {
  g.touched.clear();
  if (g.el.isConnected) for (const f of fieldsOf(g.el)) g.before.set(f, valueOf(f));
  // The school changed while the answer was on its way: sent is sent.
  const who = getExpectedSchool();
  for (const key of allKeys()) if (who && key.startsWith(`${KEPT_FORMS}${who.userId}:`)) write(key, read(key).filter((f) => f.id !== g.id));
}

function watchRequests(): void {
  const plain = window.fetch.bind(window);
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
    if (method === "GET" || method === "HEAD" || !groups.size) return plain(input, init);
    let sent: Group[] = [];
    try {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, window.location.href);
      if (/^\/api\//.test(url.pathname) && !NOT_SENDING.test(url.pathname)) {
        // Changed and sent in one: it saves by itself.
        if (last?.group && !last.pressed && Date.now() - last.at < 1500 && kindOf(last.el as Field) !== "text") last.group.touched.delete(last.el as Field);
        const body = init?.body;
        sent = sentWith(typeof body === "string" ? body : body instanceof FormData ? [...body.values()].filter((v) => typeof v === "string").map((v) => JSON.stringify(v)).join("\n") : "");
      }
    } catch {
      /* the page's request goes out whatever happens here */
    }
    const res = await plain(input, init);
    if (res.ok) sent.forEach(forgetSent);
    return res;
  };
}

// ── leaving the school ───────────────────────────────────────────────────────

// Each of their roles in a school has its own: what an admin was writing never comes back in the student's profile.
const keyOf = (o: { userId: string; schoolId: string; role: string | null }) => `${KEPT_FORMS}${o.userId}:${o.schoolId}:${o.role ?? ""}`;
function allKeys(): string[] {
  try {
    return Object.keys(localStorage).filter((k) => k.startsWith(KEPT_FORMS));
  } catch {
    return [];
  }
}
function read(key: string): KeptForm[] {
  try {
    const list = JSON.parse(localStorage.getItem(key) ?? "[]") as KeptForm[];
    return Array.isArray(list) ? list.filter((f) => f?.id && Array.isArray(f.fields) && Date.now() - f.at < WEEK_MS) : [];
  } catch {
    return [];
  }
}
function write(key: string, list: KeptForm[]): void {
  try {
    let keep = list.slice(-MOST_FORMS);
    while (keep.length && JSON.stringify(keep).length > MOST_TEXT) keep = keep.slice(1);
    if (keep.length) localStorage.setItem(key, JSON.stringify(keep));
    else localStorage.removeItem(key);
  } catch {
    /* storage full or unavailable: nothing is kept, as before */
  }
}

function takeDown(g: Group): KeptForm | null {
  if (!g.el.isConnected || !g.touched.size) return null;
  const all = fieldsOf(g.el).map((el): [Field, string] => [el, signOf(el)]);
  const fields: KeptField[] = [];
  const others: [string, string][] = [];
  for (const [el, sign] of all) {
    const kind = kindOf(el);
    const before = g.before.get(el) ?? "";
    const value = valueOf(el);
    const mine = g.touched.has(el);
    if (mine && value !== before && !(kind === "tick" && value !== "true" && /radio/.test(sign))) fields.push({ sign, row: rowOf(el, sign, all), kind, before, value, label: labelOf(el) });
    else if (!mine && kind === "text" && !/^(date|time|datetime-local|month|week|color)$/.test((el as HTMLInputElement).type)) others.push([`${sign}|${rowOf(el, sign, all)}`, g.before.get(el) ?? value]);
  }
  // Only choices, outside a form: a filter of the page.
  const written = fields.some((f) => f.kind === "text" && f.value.trim());
  if (!fields.length || (!written && !g.el.closest("form, [role=dialog], [role=alertdialog]"))) return null;
  return { id: g.id, path: g.path, page: squeeze(document.querySelector("main h1, h1")?.textContent).slice(0, 80), title: titleOf(g.el), others, fields, at: Date.now() };
}

/** What is half-filled on this page stays for the school it is about. Before anything of the page goes. */
export function keepForms(): number {
  const who = owner();
  if (!who) return 0;
  const taken = [...groups].map(takeDown).filter((f): f is KeptForm => !!f);
  if (taken.length) {
    const key = keyOf(who);
    const had = read(key);
    // One move is noticed more than once, and by the second time the page is falling apart (a list that
    // may not be read any more is a "try again"): what was in the first copy and has no field now stays.
    for (const f of taken) {
      const first = had.find((h) => h.id === f.id && Date.now() - h.at < 10_000);
      const el = [...groups].find((g) => g.id === f.id)?.el;
      if (!first || !el) continue;
      const there = new Set(fieldsOf(el).map(signOf));
      f.fields.push(...first.fields.filter((k) => !there.has(k.sign)));
    }
    write(key, [...had.filter((f) => !taken.some((n) => n.id === f.id)), ...taken]);
  }
  return taken.length;
}

/** What was kept for that school (and the role used there). */
export function formsKeptIn(userId: string, schoolId: string, role: string | null): KeptForm[] {
  return read(keyOf({ userId, schoolId, role }));
}
/** What waits for this person in the school this tab shows. */
export function formsWaiting(userId: string, schoolId: string): KeptForm[] {
  const who = owner();
  return who?.userId === userId && who.schoolId === schoolId ? read(keyOf(who)) : [];
}
export function discardForm(id: string): void {
  for (const key of allKeys()) {
    const list = read(key);
    if (list.some((f) => f.id === id)) write(key, list.filter((f) => f.id !== id));
  }
}

// ── back in the school ───────────────────────────────────────────────────────

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const tell = (detail: KeptFormsNews) => window.dispatchEvent(new CustomEvent(KEPT_FORMS_EVENT, { detail }));

function type(el: Field, value: string): void {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
}
/** Until it is so, looked at again and again: a slow phone takes its time over each step. */
async function until(so: () => boolean, ms: number): Promise<boolean> {
  for (const end = Date.now() + ms; !so(); ) {
    if (Date.now() > end) return so();
    await wait(40);
  }
  return true;
}
/** Opens the picker and takes the choice with these words, as somebody without a mouse would. */
async function pick(el: Field, words: string): Promise<void> {
  const key = (at: Element, k: string) => at.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true }));
  const open = () => el.getAttribute("aria-expanded") === "true";
  if (open()) return;
  key(el, "Enter");
  if (!(await until(open, 600))) el.click();
  let option: HTMLElement | undefined;
  const taken = () => valueOf(el) === words;
  await until(() => !!(option = [...document.querySelectorAll<HTMLElement>("[role=option]")].find((o) => squeeze(o.textContent) === words)), 1500);
  if (option) {
    option.focus();
    key(option, "Enter");
    if (!(await until(taken, 600)) && option.isConnected) option.click();
    await until(taken, 600);
  }
  if (!(await until(() => !open(), 300))) key(document.activeElement ?? el, "Escape");
}

/** The form on the page this was written in, if it is there and says what it said. */
function find(form: KeptForm): { el: Element; at: Map<KeptField, Field> } | null {
  for (const el of document.querySelectorAll(GROUPS)) {
    if (titleOf(el) !== form.title) continue;
    const all = fieldsOf(el).map((f): [Field, string] => [f, signOf(f)]);
    const at = new Map<KeptField, Field>();
    for (const k of form.fields) {
      const f = all.find(([o, s]) => s === k.sign && rowOf(o, s, all) === k.row)?.[0];
      if (f) at.set(k, f);
    }
    if (!at.size) continue;
    const now = new Map(all.map(([o, s]) => [`${s}|${rowOf(o, s, all)}`, valueOf(o)]));
    // Fields that only appear with a choice aren't there yet; one that says something else is another person's form.
    if (form.others.every(([s, v]) => !now.has(s) || now.get(s) === v)) return { el, at };
  }
  return null;
}

let busy = false;
/** How often a form was tried without getting any further, and how much of it was in by then. */
const tries = new Map<string, { idle: number; most: number }>();
const seen = new Map<string, Element>();
async function putBack(): Promise<void> {
  const who = owner();
  if (busy || !who || document.querySelector("[data-testid=school-switch-cover]")) return;
  const path = herePath();
  const key = keyOf(who);
  const form = read(key).find((f) => f.path === path && find(f));
  if (!form) return seen.clear();
  busy = true;
  try {
    const found = find(form)!;
    // The same form twice in a row: not one that is still being drawn.
    if (seen.get(form.id) !== found.el) {
      seen.clear();
      seen.set(form.id, found.el);
      return;
    }
    const g = followGroup(found.el);
    if (!g) return;
    const still = () => getExpectedSchool()?.schoolId === who.schoolId && getExpectedSchool()?.role === who.role && getExpectedSchool()?.userId === who.userId && herePath() === path && found.el.isConnected;
    const done = new Set<KeptField>();
    // Choices first: they may bring the fields the rest was written in.
    for (const kind of ["pick", "select", "tick", "text"] as Kind[]) {
      for (const k of form.fields.filter((f) => f.kind === kind)) {
        if (!still()) return;
        const el = find(form)?.at.get(k) ?? found.at.get(k);
        if (!el?.isConnected) continue;
        if (valueOf(el) !== k.value) {
          if (valueOf(el) !== k.before) continue; // somebody has written something else there since
          if (kind === "pick") await pick(el, k.value);
          else if (kind === "tick") el.click();
          else type(el, k.value);
          await wait(30);
        }
        if (valueOf(el) !== k.value) continue;
        g.before.set(el, k.before);
        g.touched.add(el);
        done.add(k);
      }
    }
    // A form that sets itself once more when its data comes takes it away again.
    await wait(700);
    const now = still() ? find({ ...form, others: [] }) : null;
    const lost = form.fields.filter((k) => !done.has(k) || (now?.at.get(k) && valueOf(now.at.get(k)!) !== k.value && valueOf(now.at.get(k)!) === k.before));
    const before = tries.get(form.id) ?? { idle: 0, most: 0 };
    const back = form.fields.length - lost.length;
    const idle = back > before.most ? 0 : before.idle + 1;
    tries.set(form.id, { idle, most: Math.max(back, before.most) });
    // A choice brings a field, the field its list: as long as more comes back, and three times more.
    if (!now || (lost.length && idle < 4)) return;
    discardForm(form.id);
    if (lost.length < form.fields.length) tell({ what: "back", form });
    if (lost.length) tell({ what: "left-over", form: { ...form, fields: lost } });
  } finally {
    busy = false;
  }
}

let installed = false;
export function installFormKeeper(): void {
  if (installed || typeof window === "undefined") return;
  installed = true;
  document.addEventListener("focusin", onFocus, true);
  document.addEventListener("input", onInput, true);
  document.addEventListener("click", onPress, true);
  // A picker opens as the button goes down, and its click then lands elsewhere.
  document.addEventListener("pointerdown", (e) => { if ((e.target as Element | null)?.closest?.("[role=combobox]")) onPress(e); }, true);
  document.addEventListener("keydown", onPress, true);
  watchRequests();
  onLeavingSchool(keepForms);
  // Old ones go, whoever they were of.
  for (const key of allKeys()) write(key, read(key));
  setInterval(() => {
    if (document.visibilityState === "visible" && allKeys().length) void putBack().catch(() => {});
  }, 400);
}
