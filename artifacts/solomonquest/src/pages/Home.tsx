import { useEffect, useMemo } from "react";
import { START_SCHOOL_PATH } from "@/lib/joinSchool";
import { Link } from "wouter";
import { useListSchools } from "@workspace/api-client-react";
import {
  ArrowRight,
  ArrowUpRight,
  BadgeCheck,
  BookOpenCheck,
  ClipboardList,
  FileCheck2,
  GraduationCap,
  KeyRound,
  Layers,
  Lock,
  MessagesSquare,
  Palette,
  Plus,
  Receipt,
  ScrollText,
  ShieldCheck,
} from "lucide-react";
import { SafeImage, sizedImageUrl } from "@/components/common/SafeImage";
import { PublicLayout } from "@/components/layout/PublicLayout";
import { BrandSymbol } from "@/components/brand/BrandMark";
import { HeroSlideshow } from "@/components/public/HeroSlideshow";
import {
  Container,
  Eyebrow,
  schoolTileColors,
  goldCta,
  inlineLink,
  nightCta,
  quietCta,
} from "@/components/public/Primitives";
import { Skeleton } from "@/components/ui/skeleton";
import { setPageMeta } from "@/lib/seo";
import { rich } from "@/components/public/RichText";
import { t } from "@/i18n";

// Copy lives in locales/<lang>/public.json under public.home.*; these only
// pair each block with its icon and key.
const FEATURES = [
  { icon: ClipboardList, key: "admissions" },
  { icon: BookOpenCheck, key: "courses" },
  { icon: ScrollText, key: "grades" },
  { icon: Receipt, key: "tuition" },
  { icon: MessagesSquare, key: "community" },
  { icon: Palette, key: "brand" },
] as const;

const ROLES = [
  { n: "I", key: "leaders" },
  { n: "II", key: "teachers" },
  { n: "III", key: "students" },
  { n: "IV", key: "parents" },
] as const;
const ROLE_POINTS = ["p1", "p2", "p3", "p4"] as const;

const TRUST = [
  { icon: Layers, key: "separate" },
  { icon: KeyRound, key: "roles" },
  { icon: Lock, key: "encrypted" },
  { icon: BadgeCheck, key: "records" },
] as const;

const STEPS = ["tell", "review", "make"] as const;

const FAQ = ["who", "start", "join", "records", "payments", "brand", "verify", "maker"] as const;

const GLANCE = [
  { icon: ShieldCheck, key: "roles" },
  { icon: Layers, key: "separate" },
  { icon: Lock, key: "encrypted" },
  { icon: FileCheck2, key: "verifiable" },
] as const;

export default function Home() {
  const { data: schools, isLoading } = useListSchools();

  useEffect(() => {
    setPageMeta({
      title: t("public.home.metaTitle"),
      description: t("public.home.metaDescription"),
    });
  }, []);

  // HSMM's public page, if it's published on the platform. Matched by name or
  // slug so the links keep working whatever slug the school chose.
  const hsmm = useMemo(
    () => (schools ?? []).find((s) => /harvest/i.test(s.name) || /^(hsmm|harvest)/i.test(s.slug)),
    [schools],
  );
  const listed = [...(hsmm ? [hsmm] : []), ...(schools ?? []).filter((s) => s.id !== hsmm?.id)];

  return (
    <PublicLayout showFeatured>
      {/* ── Hero ─────────────────────────────────────────────────────────── */}
      <section className="relative isolate -mt-16 overflow-hidden bg-paper pt-16 md:-mt-[72px] md:pt-[72px]">
        <div aria-hidden="true" className="pointer-events-none absolute inset-0 -z-10">
          <div className="absolute right-[-12rem] top-[-10rem] h-[40rem] w-[40rem] rounded-full bg-[radial-gradient(closest-side,rgba(201,160,84,0.16),transparent)] dark:bg-[radial-gradient(closest-side,rgba(201,160,84,0.09),transparent)]" />
          <div className="absolute inset-x-0 bottom-0 h-px bg-hairline" />
          <div className="sq-grain absolute inset-0 opacity-[0.035] mix-blend-multiply dark:opacity-[0.05] dark:mix-blend-screen" />
        </div>
        <Container className="grid items-center gap-14 pb-20 pt-10 sm:pt-16 lg:grid-cols-[1.05fr_1fr] lg:gap-12 lg:pb-28 lg:pt-20">
          <div className="max-w-xl">
            <div className="sq-rise" style={{ ["--i" as string]: 0 }}>
              <Eyebrow>{t("public.home.hero.eyebrow")}</Eyebrow>
            </div>
            <h1 className="sq-display sq-rise mt-6 text-ink" style={{ ["--i" as string]: 1 }}>
              {rich(t("public.home.hero.title"), {
                em: (s) => <em className="font-medium italic text-gold-ink">{s}</em>,
              })}
            </h1>
            <p className="sq-lead sq-rise mt-6 text-ink-soft" style={{ ["--i" as string]: 2 }}>
              {t("public.home.hero.lead")}
            </p>
            <div className="sq-rise mt-9 flex flex-col gap-3 sm:flex-row" style={{ ["--i" as string]: 3 }}>
              <Link href={START_SCHOOL_PATH} className={goldCta}>
                {t("public.cta.createSchool")} <ArrowRight className="h-4 w-4" aria-hidden="true" />
              </Link>
              <Link href="/onboarding/join" className={quietCta}>
                {t("public.cta.joinSchool")}
              </Link>
            </div>
            <p className="sq-rise mt-5 text-sm text-ink-soft" style={{ ["--i" as string]: 4 }}>
              {rich(t("public.home.hero.haveAccount"), {
                link: (s) => (
                  <Link href="/auth/login" className={inlineLink}>
                    {s}
                  </Link>
                ),
              })}
            </p>
          </div>
          <div className="pb-6 lg:pl-4">
            <HeroSlideshow
              hsmm={hsmm ? { name: hsmm.name, slug: hsmm.slug, logoUrl: (hsmm as { logoUrl?: string | null }).logoUrl ?? null } : null}
              schools={(schools ?? [])
                .filter((s) => s.id !== hsmm?.id && !!s.slug)
                .map((s) => {
                  const x = s as unknown as Record<string, unknown>;
                  return {
                    id: String(s.id),
                    name: s.name,
                    slug: s.slug,
                    logoUrl: (x.logoUrl ?? x.logo_url ?? null) as string | null,
                    tagline: (x.tagline ?? null) as string | null,
                    primaryColor: (x.primaryColor ?? x.primary_color ?? null) as string | null,
                    bannerUrl: (x.banner_url ?? x.bannerUrl ?? null) as string | null,
                    createdAt: (x.createdAt ?? x.created_at ?? null) as string | null,
                  };
                })}
            />
          </div>
        </Container>
      </section>

      {/* ── Assurances strip ─────────────────────────────────────────────── */}
      <section aria-label={t("public.home.glance.label")} className="border-b border-hairline bg-paper">
        <Container>
          <ul className="grid grid-cols-1 divide-y divide-hairline sm:grid-cols-2 sm:divide-y-0 lg:grid-cols-4 lg:divide-x">
            {GLANCE.map(({ icon: Icon, key }) => (
              <li key={key} className="flex items-start gap-3.5 py-6 lg:px-6 lg:first:pl-0 lg:last:pr-0">
                <Icon className="mt-0.5 h-5 w-5 shrink-0 text-gold-ink" aria-hidden="true" />
                <span>
                  <span className="block text-[0.95rem] font-semibold text-ink">
                    {t(`public.home.glance.${key}.title`)}
                  </span>
                  <span className="block text-sm text-ink-soft">{t(`public.home.glance.${key}.body`)}</span>
                </span>
              </li>
            ))}
          </ul>
        </Container>
      </section>

      {/* ── What it does ─────────────────────────────────────────────────── */}
      <section id="features" className="scroll-mt-20 bg-paper py-20 sm:py-28">
        <Container>
          <div className="grid gap-6 lg:grid-cols-12 lg:items-end">
            <div className="lg:col-span-7">
              <Eyebrow>{t("public.home.features.eyebrow")}</Eyebrow>
              <h2 className="sq-h2 mt-5 text-ink">
                {t("public.home.features.title")}
              </h2>
            </div>
            <p className="sq-lead text-ink-soft lg:col-span-5 lg:pb-2">
              {t("public.home.features.lead")}
            </p>
          </div>
          <ul className="mt-14 grid gap-px overflow-hidden rounded-2xl border border-hairline bg-hairline sm:grid-cols-2 lg:grid-cols-3">
            {FEATURES.map(({ icon: Icon, key }) => (
              <li key={key} className="group bg-paper-card p-7 transition-colors duration-300 hover:bg-paper sm:p-8">
                <span className="flex h-11 w-11 items-center justify-center rounded-full border border-hairline text-gold-ink transition-colors duration-300 group-hover:border-gold-fill/60">
                  <Icon className="h-5 w-5" aria-hidden="true" />
                </span>
                <h3 className="sq-h3 mt-6 text-ink">{t(`public.home.features.${key}.title`)}</h3>
                <p className="mt-3 leading-relaxed text-ink-soft">{t(`public.home.features.${key}.body`)}</p>
              </li>
            ))}
          </ul>
        </Container>
      </section>

      {/* ── Who it's for ─────────────────────────────────────────────────── */}
      <section id="roles" className="scroll-mt-20 border-y border-hairline bg-paper-2 py-20 sm:py-28">
        <Container>
          <div className="max-w-2xl">
            <Eyebrow>{t("public.home.roles.eyebrow")}</Eyebrow>
            <h2 className="sq-h2 mt-5 text-ink">{t("public.home.roles.title")}</h2>
            <p className="sq-lead mt-5 text-ink-soft">
              {t("public.home.roles.lead")}
            </p>
          </div>
          <div className="mt-14 grid gap-5 md:grid-cols-2">
            {ROLES.map((r) => (
              <article key={r.key} className="rounded-2xl border border-hairline bg-paper-card p-7 sm:p-9">
                <div className="flex items-baseline gap-4 border-b border-hairline pb-5">
                  <span className="font-serif text-2xl italic text-gold-ink" aria-hidden="true">
                    {r.n}
                  </span>
                  <div>
                    <h3 className="sq-h3 text-ink">{t(`public.home.roles.${r.key}.who`)}</h3>
                    <p className="mt-1 text-ink-soft">{t(`public.home.roles.${r.key}.lead`)}</p>
                  </div>
                </div>
                <ul className="mt-5 space-y-3">
                  {ROLE_POINTS.map((p) => (
                    <li key={p} className="flex gap-3 text-[0.95rem] leading-relaxed text-ink">
                      <span aria-hidden="true" className="mt-[0.7em] h-px w-3 shrink-0 bg-gold-fill" />
                      {t(`public.home.roles.${r.key}.${p}`)}
                    </li>
                  ))}
                </ul>
              </article>
            ))}
          </div>
        </Container>
      </section>

      {/* ── Trust ────────────────────────────────────────────────────────── */}
      <section
        id="trust"
        className="relative isolate scroll-mt-20 overflow-hidden bg-night py-20 text-[#f4efe3] sm:py-28"
      >
        <div aria-hidden="true" className="pointer-events-none absolute inset-0 -z-10">
          <div className="absolute -left-40 top-0 h-[30rem] w-[30rem] rounded-full bg-[radial-gradient(closest-side,rgba(201,160,84,0.13),transparent)]" />
          <div className="sq-grain absolute inset-0 opacity-[0.05] mix-blend-screen" />
        </div>
        <Container>
          <div className="grid gap-12 lg:grid-cols-12">
            <div className="lg:col-span-5">
              <Eyebrow onNight>{t("public.home.trust.eyebrow")}</Eyebrow>
              <h2 className="sq-h2 mt-5">{t("public.home.trust.title")}</h2>
              <p className="sq-lead mt-5 text-[#b8bdc8]">
                {t("public.home.trust.lead")}
              </p>
              <Link href="/verify" className={`${nightCta} mt-8`}>
                {t("public.cta.verifyCertificate")} <ArrowUpRight className="h-4 w-4" aria-hidden="true" />
              </Link>
            </div>
            <ul className="grid gap-x-10 gap-y-10 sm:grid-cols-2 lg:col-span-7">
              {TRUST.map(({ icon: Icon, key }) => (
                <li key={key} className="border-t border-white/12 pt-6">
                  <Icon className="h-5 w-5 text-[#d6b673]" aria-hidden="true" />
                  <h3 className="mt-4 font-serif text-[1.45rem] font-semibold leading-snug">
                    {t(`public.home.trust.${key}.title`)}
                  </h3>
                  <p className="mt-2.5 leading-relaxed text-[#b8bdc8]">{t(`public.home.trust.${key}.body`)}</p>
                </li>
              ))}
            </ul>
          </div>
        </Container>
      </section>

      {/* ── How to start ─────────────────────────────────────────────────── */}
      <section id="start" className="scroll-mt-20 bg-paper py-20 sm:py-28">
        <Container>
          <div className="grid gap-14 lg:grid-cols-12">
            <div className="lg:col-span-4">
              <Eyebrow>{t("public.home.start.eyebrow")}</Eyebrow>
              <h2 className="sq-h2 mt-5 text-ink">{t("public.home.start.title")}</h2>
            </div>
            <ol className="space-y-0 lg:col-span-8">
              {STEPS.map((s, i) => (
                <li
                  key={s}
                  className="grid grid-cols-[3.25rem_1fr] gap-4 border-t border-hairline py-7 last:border-b sm:grid-cols-[5rem_1fr]"
                >
                  <span
                    className="font-serif text-4xl leading-none text-gold-ink [font-variant-numeric:lining-nums] sm:text-5xl"
                    aria-hidden="true"
                  >
                    {String(i + 1).padStart(2, "0")}
                  </span>
                  <div>
                    <h3 className="sq-h3 text-ink">
                      <span className="sr-only">{t("public.home.start.stepLabel", { n: i + 1 })} </span>
                      {t(`public.home.start.${s}.title`)}
                    </h3>
                    <p className="mt-2 max-w-xl leading-relaxed text-ink-soft">{t(`public.home.start.${s}.body`)}</p>
                  </div>
                </li>
              ))}
            </ol>
          </div>
          <div className="mt-12 flex flex-col gap-6 rounded-2xl border border-hairline bg-paper-2 p-7 sm:flex-row sm:items-center sm:justify-between sm:p-9 lg:ml-[33.33%]">
            <div>
              <p className="font-serif text-2xl font-semibold text-ink">{t("public.home.start.joinTitle")}</p>
              <p className="mt-1.5 text-ink-soft">
                {t("public.home.start.joinBody")}
              </p>
            </div>
            <Link href="/onboarding/join" className={`${quietCta} shrink-0`}>
              {t("public.cta.joinSchool")} <ArrowRight className="h-4 w-4" aria-hidden="true" />
            </Link>
          </div>
        </Container>
      </section>

      {/* ── Schools ──────────────────────────────────────────────────────── */}
      <section id="explore" className="scroll-mt-20 border-y border-hairline bg-paper-2 py-20 sm:py-24">
        <Container>
          <div className="flex flex-col gap-5 sm:flex-row sm:items-end sm:justify-between">
            <div>
              <Eyebrow>{t("public.home.schools.eyebrow")}</Eyebrow>
              <h2 className="sq-h2 mt-5 text-ink">{t("public.home.schools.title")}</h2>
              <p className="mt-3 text-ink-soft">{t("public.home.schools.lead")}</p>
            </div>
          </div>

          {isLoading ? (
            <div className="mt-10 grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
              {[1, 2, 3].map((i) => (
                <Skeleton key={i} className="h-[92px] rounded-2xl" />
              ))}
            </div>
          ) : listed.length > 0 ? (
            <ul className="mt-10 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {listed.map((school) => {
                return (
                  <li key={school.id}>
                    <Link
                      href={`/${school.slug}`}
                      className="group flex items-center gap-4 rounded-2xl border border-hairline bg-paper-card p-4 pr-5 transition-[transform,box-shadow,border-color] duration-300 hover:-translate-y-0.5 hover:border-gold-fill/50 hover:shadow-[0_20px_40px_-28px_rgba(20,29,51,0.5)]"
                    >
                      <span
                        className="flex h-14 w-14 shrink-0 items-center justify-center overflow-hidden rounded-xl font-serif text-2xl font-semibold"
                        style={schoolTileColors(school.primaryColor)}
                      >
                        {school.logoUrl ? (
                          <SafeImage
                            src={sizedImageUrl(school.logoUrl, 112)}
                            alt=""
                            loading="lazy"
                            decoding="async"
                            width={56}
                            height={56}
                            className="h-full w-full bg-white object-contain p-1"
                            fallback={school.name.charAt(0)}
                          />
                        ) : (
                          school.name.charAt(0)
                        )}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-serif text-xl font-semibold text-ink">{school.name}</span>
                        <span className="block text-sm text-ink-soft">{t("public.home.schools.cardSub")}</span>
                      </span>
                      <ArrowUpRight
                        className="h-5 w-5 shrink-0 text-ink-soft transition-transform duration-300 group-hover:-translate-y-0.5 group-hover:translate-x-0.5 group-hover:text-gold-ink"
                        aria-hidden="true"
                      />
                    </Link>
                  </li>
                );
              })}
            </ul>
          ) : (
            <div className="mt-10 rounded-2xl border border-dashed border-hairline p-10 text-center">
              <GraduationCap className="mx-auto h-8 w-8 text-gold-ink" aria-hidden="true" />
              <p className="mt-3 font-serif text-xl text-ink">{t("public.home.schools.emptyTitle")}</p>
              <p className="mt-1 text-sm text-ink-soft">{t("public.home.schools.emptyBody")}</p>
            </div>
          )}
        </Container>
      </section>

      {/* ── FAQ ──────────────────────────────────────────────────────────── */}
      <section id="faq" className="scroll-mt-20 bg-paper py-20 sm:py-28">
        <Container className="grid gap-12 lg:grid-cols-12">
          <div className="lg:col-span-4">
            <Eyebrow>{t("public.home.faq.eyebrow")}</Eyebrow>
            <h2 className="sq-h2 mt-5 text-ink">{t("public.home.faq.title")}</h2>
            <p className="mt-5 text-ink-soft">
              {rich(t("public.home.faq.lead"), {
                link: (s) => (
                  <Link href="/help" className={inlineLink}>
                    {s}
                  </Link>
                ),
              })}
            </p>
          </div>
          <div className="border-t border-hairline lg:col-span-8">
            {FAQ.map((f) => (
              <details key={f} className="sq-faq group border-b border-hairline">
                <summary className="flex min-h-[4.25rem] cursor-pointer items-center justify-between gap-6 py-5 text-left font-serif text-[1.3rem] font-semibold leading-snug text-ink transition-colors hover:text-gold-ink sm:text-[1.45rem]">
                  <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{t(`public.home.faq.${f}.q`)}</span>
                  <span className="sq-faq-icon flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-hairline text-gold-ink transition-transform duration-300">
                    <Plus className="h-4 w-4" aria-hidden="true" />
                  </span>
                </summary>
                <p className="max-w-2xl pb-7 pr-12 leading-relaxed text-ink-soft">{t(`public.home.faq.${f}.a`)}</p>
              </details>
            ))}
          </div>
        </Container>
      </section>

      {/* ── About / attribution ──────────────────────────────────────────── */}
      <section aria-labelledby="about-heading" className="border-t border-hairline bg-paper-2 py-20 sm:py-24">
        <Container className="grid items-center gap-10 md:grid-cols-[auto_1fr] md:gap-14">
          <div className="relative mx-auto flex h-40 max-h-[60vw] w-40 max-w-[60vw] items-center justify-center rounded-full bg-[#141d33] shadow-[0_30px_60px_-30px_rgba(20,29,51,0.6)] ring-1 ring-[#c9a054]/40 sm:h-48 sm:w-48 md:mx-0">
            <span aria-hidden="true" className="absolute inset-2.5 rounded-full border border-[#c9a054]/30" />
            <BrandSymbol className="h-20 w-20 text-[#f4efe3] sm:h-24 sm:w-24" />
          </div>
          <div className="max-w-2xl">
            <Eyebrow>{t("public.home.about.eyebrow")}</Eyebrow>
            <h2
              id="about-heading"
              className="mt-5 font-serif text-[clamp(1.75rem,1.4rem+1.4vw,2.5rem)] font-medium leading-tight text-ink"
            >
              {t("public.home.about.title")}
            </h2>
            <p className="mt-4 leading-relaxed text-ink-soft">
              {t("public.home.about.body")}{" "}
              <span className="font-serif text-lg italic text-ink">{t("public.home.about.quote")}</span>{" "}
              <span className="whitespace-nowrap text-sm">{t("public.home.about.reference")}</span>
            </p>
            {hsmm && (
              <Link href={`/${hsmm.slug}`} className={`${inlineLink} mt-5 inline-flex items-center gap-1.5`}>
                {t("public.home.about.visitHsmm")} <ArrowUpRight className="h-4 w-4" aria-hidden="true" />
              </Link>
            )}
          </div>
        </Container>
      </section>

      {/* ── Closing call to action ───────────────────────────────────────── */}
      <section className="relative isolate overflow-hidden bg-[#141d33] text-[#f4efe3]">
        <div aria-hidden="true" className="pointer-events-none absolute inset-0 -z-10">
          <div className="absolute -right-32 -top-40 h-[32rem] w-[32rem] rounded-full bg-[radial-gradient(closest-side,rgba(201,160,84,0.2),transparent)]" />
          <div className="sq-grain absolute inset-0 opacity-[0.05] mix-blend-screen" />
        </div>
        <Container className="flex flex-col gap-10 py-20 sm:py-24 lg:flex-row lg:items-end lg:justify-between">
          <div className="max-w-2xl">
            <Eyebrow onNight>{t("public.home.closing.eyebrow")}</Eyebrow>
            <h2 className="sq-h2 mt-5">{t("public.home.closing.title")}</h2>
            <p className="sq-lead mt-5 text-[#b8bdc8]">
              {t("public.home.closing.lead")}
            </p>
          </div>
          <div className="flex flex-col gap-3 sm:flex-row lg:shrink-0">
            <Link href={START_SCHOOL_PATH} className={goldCta}>
              {t("public.cta.createSchool")} <ArrowRight className="h-4 w-4" aria-hidden="true" />
            </Link>
            <Link href="/onboarding/join" className={nightCta}>
              {t("public.cta.joinSchool")}
            </Link>
          </div>
        </Container>
      </section>
    </PublicLayout>
  );
}
