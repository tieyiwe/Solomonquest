/**
 * Automatic chat translation (client side).
 *
 * Messages on screen ask for their translation into the reader's app language.
 * Requests are batched (one call per screenful, ~120ms debounce), and results
 * are kept for the session, so scrolling back and forth costs nothing. The
 * server stores each translation once per language and reuses it for everyone.
 */
import { useEffect, useState, useSyncExternalStore } from "react";
import { getLocale, bcp47 } from "@/i18n";
import { apiFetch } from "./chatApi";

export type TranslationState =
  | { status: "pending" }
  | { status: "translated"; text: string; sourceLang: string }
  | { status: "same" }
  | { status: "skipped" };

const AUTO_KEY = "sq_chat_auto_translate";
const results = new Map<string, TranslationState>();
const listeners = new Set<() => void>();
let queue = new Set<string>();
let timer: ReturnType<typeof setTimeout> | null = null;
let lastNotice: string | null = null;

function emit() {
  for (const l of listeners) l();
}

function cacheKey(id: string, content: string, lang: string) {
  // Content length + edges: an edited message gets a fresh translation.
  return `${id}|${lang}|${content.length}|${content.slice(0, 12)}|${content.slice(-12)}`;
}

const idToKey = new Map<string, string>();

async function flush() {
  timer = null;
  const ids = [...queue];
  queue = new Set();
  const lang = getLocale();
  for (let i = 0; i < ids.length; i += 40) {
    const batch = ids.slice(i, i + 40);
    try {
      const res = await apiFetch("/api/chat/translate", {
        method: "POST",
        body: JSON.stringify({ messageIds: batch, target: lang }),
      });
      const body = res.ok ? ((await res.json()) as { results?: Record<string, TranslationState>; notice?: string }) : {};
      if (body.notice) lastNotice = body.notice;
      for (const id of batch) {
        const key = idToKey.get(`${id}|${lang}`);
        if (key) results.set(key, body.results?.[id] ?? { status: "skipped" });
      }
    } catch {
      for (const id of batch) {
        const key = idToKey.get(`${id}|${lang}`);
        if (key) results.set(key, { status: "skipped" });
      }
    }
    emit();
  }
}

function request(id: string, key: string, lang: string) {
  idToKey.set(`${id}|${lang}`, key);
  results.set(key, { status: "pending" });
  queue.add(id);
  if (!timer) timer = setTimeout(flush, 120);
}

export function isAutoTranslateOn(): boolean {
  try {
    return localStorage.getItem(AUTO_KEY) !== "off";
  } catch {
    return true;
  }
}

export function setAutoTranslate(on: boolean) {
  try {
    localStorage.setItem(AUTO_KEY, on ? "on" : "off");
  } catch {
    /* private mode */
  }
  emit();
  void apiFetch("/api/users/me/chat-auto-translate", { method: "PUT", body: JSON.stringify({ enabled: on }) }).catch(() => {});
}

/** Follow the setting saved on the account, unless this browser already has one. */
export function adoptAccountSetting(enabled: boolean | null | undefined) {
  if (enabled === false) {
    try {
      if (localStorage.getItem(AUTO_KEY) === null) {
        localStorage.setItem(AUTO_KEY, "off");
        emit();
      }
    } catch {
      /* ignore */
    }
  }
}

function subscribe(cb: () => void) {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

export function useAutoTranslate(): boolean {
  return useSyncExternalStore(subscribe, isAutoTranslateOn, () => true);
}

/**
 * The translation for one message, or null when it should show as written
 * (own message, translation off, too short, already in the reader's language).
 */
export function useMessageTranslation(
  msg: { id: string; content: string; _optimistic?: boolean } | null,
  enabled: boolean,
): TranslationState | null {
  const lang = getLocale();
  const key = msg ? cacheKey(msg.id, msg.content, lang) : "";
  const active = !!msg && enabled && !msg._optimistic && !!msg.content?.trim();
  const state = useSyncExternalStore(subscribe, () => (active ? results.get(key) ?? null : null), () => null);
  useEffect(() => {
    if (active && msg && !results.has(key)) request(msg.id, key, lang);
  }, [active, key, lang, msg]);
  return active ? state ?? { status: "pending" } : null;
}

/** "French", "francês"… in the reader's language. */
export function languageName(code: string): string {
  try {
    return new Intl.DisplayNames([bcp47()], { type: "language" }).of(code) ?? code;
  } catch {
    return code;
  }
}

/** Why translations are unavailable right now, if the server said so (shown once). */
export function useTranslationNotice(): string | null {
  const [notice, setNotice] = useState<string | null>(null);
  useEffect(() => subscribe(() => setNotice(lastNotice)), []);
  return notice;
}
