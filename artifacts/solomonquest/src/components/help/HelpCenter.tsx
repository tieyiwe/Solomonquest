import { useEffect, useMemo, useRef, useState } from "react";
import { SafeImage } from "@/components/common/SafeImage";
import { createPortal } from "react-dom";
import { X, Search, ChevronLeft, ChevronRight, HelpCircle, AlertCircle, CheckCircle2, PlayCircle, BookOpen } from "lucide-react";
import { Link } from "wouter";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { getHelpData, type HelpCategory, type HelpArticle, type HelpRole } from "./helpData";
import { t } from "@/i18n";
import { ht, useHelpContent } from "@/help/i18n";

/** The drawer's articles in the current language (see src/help/i18n.ts). */
function localizeCategories(categories: HelpCategory[]): HelpCategory[] {
  return categories.map((c) => ({
    ...c,
    title: ht(c.title),
    articles: c.articles.map((a) => ({
      ...a,
      title: ht(a.title),
      summary: ht(a.summary),
      imageAlt: ht(a.imageAlt),
      steps: a.steps.map((s) => ({ text: ht(s.text), detail: ht(s.detail) })),
      troubleshoot: a.troubleshoot?.map((x) => ({ problem: ht(x.problem), solution: ht(x.solution) })),
    })),
  }));
}

interface HelpCenterProps {
  role?: HelpRole | null;
  onClose: () => void;
  onStartTour: () => void;
}

type View =
  | { type: "home" }
  | { type: "category"; categoryId: string }
  | { type: "article"; categoryId: string; articleId: string };

export function HelpCenter(props: HelpCenterProps) {
  // Translations are fetched on demand; English is built in.
  const ready = useHelpContent("drawer");
  return ready ? <HelpDrawer {...props} /> : null;
}

function HelpDrawer({ role, onClose, onStartTour }: HelpCenterProps) {
  const [view, setView] = useState<View>({ type: "home" });
  const [search, setSearch] = useState("");
  const [visible, setVisible] = useState(false);

  // Animate in
  useState(() => {
    const t = setTimeout(() => setVisible(true), 20);
    return () => clearTimeout(t);
  });

  const categories = useMemo(() => localizeCategories(getHelpData(role)), [role]);

  // Flatten articles for search
  const allArticles = useMemo(
    () =>
      categories.flatMap((cat) =>
        cat.articles.map((art) => ({ ...art, categoryId: cat.id, categoryTitle: cat.title }))
      ),
    [categories]
  );

  const searchResults = useMemo(() => {
    if (!search.trim()) return [];
    // case- and accent-insensitive
    const norm = (x: string) => x.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "");
    const q = norm(search);
    return allArticles.filter(
      (a) =>
        norm(a.title).includes(q) ||
        norm(a.summary).includes(q) ||
        a.steps.some((s) => norm(s.text).includes(q))
    );
  }, [search, allArticles]);

  const handleClose = () => {
    setVisible(false);
    setTimeout(onClose, 300);
  };

  // Like every other dialog: focus goes in, Tab stays in, Escape closes and
  // the focus goes back to where it was.
  const panel = useRef<HTMLDivElement>(null);
  const closing = useRef(handleClose);
  closing.current = handleClose;
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    panel.current?.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.preventDefault(); closing.current(); return; }
      if (e.key !== "Tab" || !panel.current) return;
      const all = [...panel.current.querySelectorAll<HTMLElement>("a[href],button:not([disabled]),input,select,textarea,[tabindex='0']")].filter((x) => x.getClientRects().length > 0);
      const first = all[0], last = all[all.length - 1], at = document.activeElement;
      if (!first || !last) return;
      if (!panel.current.contains(at) || (e.shiftKey ? at === first || at === panel.current : at === last)) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
      }
    };
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      if (opener?.isConnected) opener.focus({ preventScroll: true });
    };
  }, []);

  const currentCategory =
    view.type !== "home"
      ? categories.find((c) => c.id === view.categoryId) ?? null
      : null;

  const currentArticle =
    view.type === "article" && currentCategory
      ? currentCategory.articles.find((a) => a.id === view.articleId) ?? null
      : null;

  const roleGuide =
    role === "admin" || role === "super_admin"
      ? t("help.drawer.guideAdmin")
      : role === "teacher"
      ? t("help.drawer.guideTeacher")
      : role === "staff"
      ? t("help.drawer.guideStaff")
      : t("help.drawer.guideStudent");

  return createPortal(
    <>
      <style>{`
        @keyframes help-screenshot-pulse {
          0%, 100% { box-shadow: 0 0 0 0 rgba(var(--primary-rgb, 37, 99, 235), 0.35); }
          50% { box-shadow: 0 0 0 6px rgba(var(--primary-rgb, 37, 99, 235), 0); }
        }
        .help-screenshot-glow {
          animation: help-screenshot-pulse 2.4s ease-in-out 2;
        }
        @media (prefers-reduced-motion: reduce) {
          .help-screenshot-glow { animation: none; }
        }
      `}</style>
      {/* Backdrop */}
      <div
        className="fixed inset-0 z-[9998] bg-black/30"
        style={{ opacity: visible ? 1 : 0, transition: "opacity 0.3s" }}
        onClick={handleClose}
      />

      {/* Drawer */}
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-label={t("help.title")}
        tabIndex={-1}
        className="fixed right-0 top-0 bottom-0 z-[9999] w-full max-w-md bg-card shadow-2xl flex flex-col outline-none"
        style={{
          transform: visible ? "translateX(0)" : "translateX(100%)",
          transition: "transform 0.35s cubic-bezier(.22,.68,0,1.2)",
        }}
      >
        {/* Top gradient accent */}
        <div className="h-1 bg-gradient-to-r from-primary via-primary to-gold shrink-0" />

        {/* Header */}
        <div className="flex items-center justify-between px-5 py-4 border-b bg-card shrink-0">
          <div className="flex items-center gap-3">
            {view.type !== "home" ? (
              <button
                onClick={() =>
                  setView(
                    view.type === "article"
                      ? { type: "category", categoryId: view.categoryId }
                      : { type: "home" }
                  )
                }
                aria-label={t("common.back")}
                className="text-muted-foreground hover:text-foreground/80 transition-colors mr-1"
              >
                <ChevronLeft className="h-5 w-5" />
              </button>
            ) : null}
            <div>
              <h2 className="font-bold text-foreground leading-tight">{t("help.title")}</h2>
              <p className="text-xs text-muted-foreground">{roleGuide}</p>
            </div>
          </div>
          <button
            onClick={handleClose}
            aria-label={t("common.close")}
            className="text-muted-foreground hover:text-foreground/80 transition-colors"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Content */}
        <div className="flex-1 overflow-y-auto">
          {/* HOME VIEW */}
          {view.type === "home" && (
            <div className="p-5 flex flex-col gap-4">
              {/* Search */}
              <div className="relative">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                <Input
                  placeholder={t("help.drawer.searchPlaceholder")}
                  aria-label={t("help.drawer.searchPlaceholder")}
                  className="pl-9"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
              </div>

              {/* Search results */}
              {search.trim() && (
                <div className="flex flex-col gap-2">
                  <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">
                    {t("help.drawer.resultsFor", { q: search })}
                  </p>
                  {searchResults.length === 0 ? (
                    <p className="text-sm text-muted-foreground py-4 text-center">{t("help.drawer.noResults")}</p>
                  ) : (
                    searchResults.map((art) => (
                      <ArticleRow
                        key={art.id}
                        article={art}
                        onClick={() => {
                          setSearch("");
                          setView({ type: "article", categoryId: art.categoryId, articleId: art.id });
                        }}
                      />
                    ))
                  )}
                </div>
              )}

              {/* No search: show categories + tour CTA */}
              {!search.trim() && (
                <>
                  {/* Full Help Center: animated, role-specific guides with deep links */}
                  <Link
                    href="/help"
                    onClick={handleClose}
                    className="flex items-center gap-3 rounded-xl bg-brand p-4 text-left text-white transition-opacity hover:opacity-95"
                    data-testid="drawer-full-help"
                  >
                    <div className="h-10 w-10 rounded-lg bg-gold/20 flex items-center justify-center shrink-0">
                      <BookOpen className="h-5 w-5 text-gold" />
                    </div>
                    <div>
                      <p className="text-sm font-semibold">{t("help.drawer.openFull")}</p>
                      <p className="text-xs text-white/70">{t("help.drawer.openFullText")}</p>
                    </div>
                    <ChevronRight className="h-4 w-4 text-gold ml-auto shrink-0" />
                  </Link>

                  {/* Take the tour CTA */}
                  <button
                    onClick={() => { handleClose(); setTimeout(onStartTour, 350); }}
                    className="flex items-center gap-3 bg-gradient-to-r from-primary/10 to-gold/10 border border-primary/20 rounded-xl p-4 hover:from-primary/15 transition-colors text-left"
                  >
                    <div className="h-10 w-10 rounded-lg bg-primary/10 flex items-center justify-center shrink-0">
                      <PlayCircle className="h-5 w-5 text-primary" />
                    </div>
                    <div>
                      <p className="text-sm font-semibold text-primary">{t("help.drawer.replayTour")}</p>
                      <p className="text-xs text-muted-foreground">{t("help.drawer.replayTourText")}</p>
                    </div>
                    <ChevronRight className="h-4 w-4 text-primary ml-auto shrink-0" />
                  </button>

                  {/* Categories */}
                  <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wider mt-1">{t("help.drawer.topics")}</p>
                  <div className="flex flex-col gap-2">
                    {categories.map((cat) => (
                      <button
                        key={cat.id}
                        onClick={() => setView({ type: "category", categoryId: cat.id })}
                        className="flex items-center gap-3 border border-border rounded-xl p-4 hover:bg-muted/50 transition-colors text-left"
                      >
                        <span className="text-2xl shrink-0">{cat.icon}</span>
                        <div className="flex-1">
                          <p className="text-sm font-semibold text-foreground">{cat.title}</p>
                          <p className="text-xs text-muted-foreground">{t("help.drawer.articles", { count: cat.articles.length })}</p>
                        </div>
                        <ChevronRight className="h-4 w-4 text-muted-foreground/60" />
                      </button>
                    ))}
                  </div>
                </>
              )}
            </div>
          )}

          {/* CATEGORY VIEW */}
          {view.type === "category" && currentCategory && (
            <div className="p-5 flex flex-col gap-4">
              <div className="flex items-center gap-3 pb-1 border-b">
                <span className="text-3xl">{currentCategory.icon}</span>
                <h3 className="font-bold text-foreground text-lg">{currentCategory.title}</h3>
              </div>
              <div className="flex flex-col gap-2">
                {currentCategory.articles.map((art) => (
                  <ArticleRow
                    key={art.id}
                    article={art}
                    onClick={() =>
                      setView({ type: "article", categoryId: currentCategory.id, articleId: art.id })
                    }
                  />
                ))}
              </div>
            </div>
          )}

          {/* ARTICLE VIEW */}
          {view.type === "article" && currentArticle && (
            <div className="p-5 flex flex-col gap-5">
              <div className="flex items-start gap-3">
                <span className="text-3xl shrink-0">{currentArticle.icon}</span>
                <div>
                  <h3 className="font-bold text-foreground text-lg leading-tight">
                    {currentArticle.title}
                  </h3>
                  <p className="text-sm text-muted-foreground mt-1">{currentArticle.summary}</p>
                </div>
              </div>

              {/* Screenshot */}
              {currentArticle.image && (
                <div className="help-screenshot-glow rounded-xl border border-border overflow-hidden">
                  <SafeImage
                    src={currentArticle.image}
                    alt={currentArticle.imageAlt ?? currentArticle.title}
                    loading="lazy"
                    className="w-full h-auto block"
                  />
                </div>
              )}

              {/* Steps */}
              <div>
                <p className="text-xs font-bold text-muted-foreground uppercase tracking-wider mb-3">
                  {t("help.drawer.stepByStep")}
                </p>
                <ol className="flex flex-col gap-3">
                  {currentArticle.steps.map((step, i) => (
                    <li key={i} className="flex gap-3">
                      <div className="flex-shrink-0 h-6 w-6 rounded-full bg-primary text-primary-foreground text-xs font-bold flex items-center justify-center mt-0.5">
                        {i + 1}
                      </div>
                      <div>
                        <p className="text-sm text-foreground">{step.text}</p>
                        {step.detail && (
                          <p className="text-xs text-muted-foreground mt-1 bg-muted/50 rounded-lg px-2.5 py-1.5 border border-border">
                            💡 {step.detail}
                          </p>
                        )}
                      </div>
                    </li>
                  ))}
                </ol>
              </div>

              {/* Troubleshooting */}
              {currentArticle.troubleshoot && currentArticle.troubleshoot.length > 0 && (
                <div>
                  <p className="text-xs font-bold text-muted-foreground uppercase tracking-wider mb-3">
                    {t("help.drawer.troubleshooting")}
                  </p>
                  <div className="flex flex-col gap-3">
                    {currentArticle.troubleshoot.map((item, i) => (
                      <div key={i} className="border border-warning/30 bg-warning/10 rounded-xl p-4">
                        <div className="flex items-start gap-2 mb-1.5">
                          <AlertCircle className="h-4 w-4 text-warning shrink-0 mt-0.5" />
                          <p className="text-sm font-semibold text-warning">{item.problem}</p>
                        </div>
                        <div className="flex items-start gap-2">
                          <CheckCircle2 className="h-4 w-4 text-success shrink-0 mt-0.5" />
                          <p className="text-sm text-foreground/80">{item.solution}</p>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Still stuck? */}
              <div className="border border-border rounded-xl p-4 bg-muted/50 text-center">
                <HelpCircle className="h-6 w-6 text-muted-foreground mx-auto mb-2" />
                <p className="text-sm font-semibold text-foreground/80">{t("help.stillStuck")}</p>
                <p className="text-xs text-muted-foreground mt-1">
                  {t("help.drawer.stillStuckText")}
                </p>
              </div>
            </div>
          )}
        </div>
      </div>
    </>,
    document.body
  );
}

function ArticleRow({ article, onClick }: { article: HelpArticle & { categoryTitle?: string }; onClick: () => void }) {
  return (
    <button
      onClick={onClick}
      className="flex items-center gap-3 border border-border rounded-xl p-3.5 hover:bg-muted/50 transition-colors text-left w-full"
    >
      <span className="text-xl shrink-0">{article.icon}</span>
      <div className="flex-1 min-w-0">
        <p className="text-sm font-semibold text-foreground truncate">{article.title}</p>
        <p className="text-xs text-muted-foreground truncate mt-0.5">{article.summary}</p>
        {article.categoryTitle && (
          <p className="text-[11px] text-primary/70 mt-0.5">{article.categoryTitle}</p>
        )}
      </div>
      <ChevronRight className="h-4 w-4 text-muted-foreground/60 shrink-0" />
    </button>
  );
}

export { HelpButton } from "./HelpButton";
