import { useEffect, useMemo } from "react";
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
import { HeroIllustration } from "@/components/public/HeroIllustration";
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

const FEATURES = [
  {
    icon: ClipboardList,
    title: "Admissions",
    body: "An online application form you design, program prices shown up front, and an optional application fee paid through Stripe on your school's own account.",
  },
  {
    icon: BookOpenCheck,
    title: "Courses and teaching",
    body: "Lessons, assignments, quizzes with question banks, attendance and live video classes, organised by program and term.",
  },
  {
    icon: ScrollText,
    title: "Grades and records",
    body: "A gradebook for teachers, transcripts for students, and certificates with a number anyone can check online.",
  },
  {
    icon: Receipt,
    title: "Tuition",
    body: "Record payments in full or in installments, send receipts, and remind families of a balance, with or without online card payments.",
  },
  {
    icon: MessagesSquare,
    title: "Community",
    body: "Announcements, chat, a discussion forum and direct messages, so the conversation about learning stays in one place.",
  },
  {
    icon: Palette,
    title: "Your name, your look",
    body: "Your logo and colours inside the app, and a public homepage with your own fonts and programs at solomonquest.com/your-school.",
  },
];

const ROLES = [
  {
    n: "I",
    who: "School leaders",
    lead: "See the whole school and run it from one place.",
    points: [
      "Review applications and approve with a welcome email",
      "Set up programs, terms, courses and staff",
      "Track tuition, receipts and the school's accounts",
      "Invite people one by one or import them in bulk",
    ],
  },
  {
    n: "II",
    who: "Teachers",
    lead: "Spend the time on teaching, not on paperwork.",
    points: [
      "Post lessons, assignments and quizzes",
      "Grade in one gradebook and give feedback",
      "Take attendance and run live classes",
      "Message students and post announcements",
    ],
  },
  {
    n: "III",
    who: "Students",
    lead: "Always know what's next and how you're doing.",
    points: [
      "Courses, due dates and grades in one view",
      "Submit work and take quizzes online",
      "Your transcript and certificates, ready to share",
      "Apply to a school and pay fees online",
    ],
  },
  {
    n: "IV",
    who: "Parents",
    lead: "Stay close to your child's progress.",
    points: [
      "A parent view of grades and progress reports",
      "Tuition balance and receipts",
      "Progress updates by email, if the school turns them on",
      "All of your linked children from one sign-in",
    ],
  },
];

const TRUST = [
  {
    icon: Layers,
    title: "Each school's data stays separate",
    body: "Every school is its own space. People in one school can't see another school's students, courses or records.",
  },
  {
    icon: KeyRound,
    title: "People see what their role allows",
    body: "Admins, teachers, students and parents each get their own view. A parent sees their own children; a student sees their own work.",
  },
  {
    icon: Lock,
    title: "Encrypted connections",
    body: "Every page and every sign-in travels over HTTPS. Card payments go through Stripe Checkout, so card numbers never pass through SolomonQuest.",
  },
  {
    icon: BadgeCheck,
    title: "Records others can trust",
    body: "Each certificate carries a number that anyone, such as an employer or another school, can check on our verification page.",
  },
];

const STEPS = [
  {
    title: "Tell us about your school",
    body: "Create an account and send a short request with your school's name and purpose.",
  },
  {
    title: "We review it",
    body: "A platform administrator reviews every new school before it goes live. You'll hear back by email.",
  },
  {
    title: "Make it yours",
    body: "Add your logo and colours, set up programs and courses, then invite your staff, students and parents.",
  },
];

const FAQ = [
  {
    q: "Who is SolomonQuest for?",
    a: "Any school that wants one place for admissions, teaching, records, tuition and communication: from a small ministry school or training institute to a primary or secondary school.",
  },
  {
    q: "How do I start a school?",
    a: "Create an account, then send a request with your school's name. A platform administrator reviews each new school before it goes live, and you'll be told by email when yours is ready.",
  },
  {
    q: "I'm a student, teacher or parent. How do I get in?",
    a: 'Most people join through the invitation link their school sends by email. Students can also find their school on the "Join your school" page and create an account there.',
  },
  {
    q: "Who can see student records?",
    a: "Only people in that school, and only what their role allows: the school's staff, the student, and parents linked to that student. Schools can't see each other's data.",
  },
  {
    q: "How are payments handled?",
    a: "Application fees and online tuition payments go through Stripe, into the school's own Stripe account. Schools can also record payments made in cash, by bank transfer or by mobile money, and send receipts, without Stripe.",
  },
  {
    q: "Can our school use its own name and colours?",
    a: "Yes. Your school gets a public homepage with your logo, colours, fonts, programs and an application form, and the app itself takes on your colours for your staff and students.",
  },
  {
    q: "How can someone check a certificate is real?",
    a: "Every certificate has a unique number. Anyone can enter it on the verification page to see who it was awarded to, by which school, and whether it is still valid.",
  },
  {
    q: "Who makes SolomonQuest?",
    a: "SolomonQuest is a platform by Harvest School of Ministries and Missions (HSMM), built and run with TIBLOGICS.",
  },
];

export default function Home() {
  const { data: schools, isLoading } = useListSchools();

  useEffect(() => {
    setPageMeta({
      title: "The school platform",
      description:
        "SolomonQuest brings admissions, courses, grades, tuition and family communication together in one place, under your school's own name.",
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
              <Eyebrow>The school platform</Eyebrow>
            </div>
            <h1 className="sq-display sq-rise mt-6 text-ink" style={{ ["--i" as string]: 1 }}>
              Your whole school, in one <em className="font-medium italic text-gold-ink">calm</em> place.
            </h1>
            <p className="sq-lead sq-rise mt-6 text-ink-soft" style={{ ["--i" as string]: 2 }}>
              SolomonQuest brings admissions, courses, grades, tuition and family communication together, under your
              school's own name. Leaders, teachers, students and parents each see what matters to them, and nothing they
              shouldn't.
            </p>
            <div className="sq-rise mt-9 flex flex-col gap-3 sm:flex-row" style={{ ["--i" as string]: 3 }}>
              <Link href="/auth/register" className={goldCta}>
                Create your school <ArrowRight className="h-4 w-4" aria-hidden="true" />
              </Link>
              <Link href="/onboarding/join" className={quietCta}>
                Join your school
              </Link>
            </div>
            <p className="sq-rise mt-5 text-sm text-ink-soft" style={{ ["--i" as string]: 4 }}>
              Already have an account?{" "}
              <Link href="/auth/login" className={inlineLink}>
                Sign in
              </Link>
            </p>
          </div>
          <div className="pb-6 lg:pl-4">
            <HeroIllustration />
          </div>
        </Container>
      </section>

      {/* ── Assurances strip ─────────────────────────────────────────────── */}
      <section aria-label="At a glance" className="border-b border-hairline bg-paper">
        <Container>
          <ul className="grid grid-cols-1 divide-y divide-hairline sm:grid-cols-2 sm:divide-y-0 lg:grid-cols-4 lg:divide-x">
            {[
              { icon: ShieldCheck, t: "Role-based access", d: "Admins, teachers, students, parents" },
              { icon: Layers, t: "Separate by school", d: "No school sees another's records" },
              { icon: Lock, t: "Encrypted in transit", d: "HTTPS on every page" },
              { icon: FileCheck2, t: "Verifiable certificates", d: "Checked online by number" },
            ].map(({ icon: Icon, t, d }) => (
              <li key={t} className="flex items-start gap-3.5 py-6 lg:px-6 lg:first:pl-0 lg:last:pr-0">
                <Icon className="mt-0.5 h-5 w-5 shrink-0 text-gold-ink" aria-hidden="true" />
                <span>
                  <span className="block text-[0.95rem] font-semibold text-ink">{t}</span>
                  <span className="block text-sm text-ink-soft">{d}</span>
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
              <Eyebrow>What it does</Eyebrow>
              <h2 className="sq-h2 mt-5 text-ink">
                Everything a school runs on, from the first application to the final certificate.
              </h2>
            </div>
            <p className="sq-lead text-ink-soft lg:col-span-5 lg:pb-2">
              No patchwork of spreadsheets, payment links and group chats. One system that knows your students, your
              courses and your money.
            </p>
          </div>
          <ul className="mt-14 grid gap-px overflow-hidden rounded-2xl border border-hairline bg-hairline sm:grid-cols-2 lg:grid-cols-3">
            {FEATURES.map(({ icon: Icon, title, body }) => (
              <li key={title} className="group bg-paper-card p-7 transition-colors duration-300 hover:bg-paper sm:p-8">
                <span className="flex h-11 w-11 items-center justify-center rounded-full border border-hairline text-gold-ink transition-colors duration-300 group-hover:border-gold-fill/60">
                  <Icon className="h-5 w-5" aria-hidden="true" />
                </span>
                <h3 className="sq-h3 mt-6 text-ink">{title}</h3>
                <p className="mt-3 leading-relaxed text-ink-soft">{body}</p>
              </li>
            ))}
          </ul>
        </Container>
      </section>

      {/* ── Who it's for ─────────────────────────────────────────────────── */}
      <section id="roles" className="scroll-mt-20 border-y border-hairline bg-paper-2 py-20 sm:py-28">
        <Container>
          <div className="max-w-2xl">
            <Eyebrow>Who it's for</Eyebrow>
            <h2 className="sq-h2 mt-5 text-ink">One school, four views. Each one clear.</h2>
            <p className="sq-lead mt-5 text-ink-soft">
              Everyone signs in to the same school, and each person sees the tools for their part in it.
            </p>
          </div>
          <div className="mt-14 grid gap-5 md:grid-cols-2">
            {ROLES.map((r) => (
              <article key={r.who} className="rounded-2xl border border-hairline bg-paper-card p-7 sm:p-9">
                <div className="flex items-baseline gap-4 border-b border-hairline pb-5">
                  <span className="font-serif text-2xl italic text-gold-ink" aria-hidden="true">
                    {r.n}
                  </span>
                  <div>
                    <h3 className="sq-h3 text-ink">{r.who}</h3>
                    <p className="mt-1 text-ink-soft">{r.lead}</p>
                  </div>
                </div>
                <ul className="mt-5 space-y-3">
                  {r.points.map((p) => (
                    <li key={p} className="flex gap-3 text-[0.95rem] leading-relaxed text-ink">
                      <span aria-hidden="true" className="mt-[0.7em] h-px w-3 shrink-0 bg-gold-fill" />
                      {p}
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
              <Eyebrow onNight>Can I trust it?</Eyebrow>
              <h2 className="sq-h2 mt-5">Student records deserve a careful home.</h2>
              <p className="sq-lead mt-5 text-[#b8bdc8]">
                Grades, payments and personal details are some of the most private things a school holds. Here is how
                SolomonQuest looks after them.
              </p>
              <Link href="/verify" className={`${nightCta} mt-8`}>
                Verify a certificate <ArrowUpRight className="h-4 w-4" aria-hidden="true" />
              </Link>
            </div>
            <ul className="grid gap-x-10 gap-y-10 sm:grid-cols-2 lg:col-span-7">
              {TRUST.map(({ icon: Icon, title, body }) => (
                <li key={title} className="border-t border-white/12 pt-6">
                  <Icon className="h-5 w-5 text-[#d6b673]" aria-hidden="true" />
                  <h3 className="mt-4 font-serif text-[1.45rem] font-semibold leading-snug">{title}</h3>
                  <p className="mt-2.5 leading-relaxed text-[#b8bdc8]">{body}</p>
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
              <Eyebrow>How to start</Eyebrow>
              <h2 className="sq-h2 mt-5 text-ink">Three steps to your school's new home.</h2>
            </div>
            <ol className="space-y-0 lg:col-span-8">
              {STEPS.map((s, i) => (
                <li
                  key={s.title}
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
                      <span className="sr-only">Step {i + 1}: </span>
                      {s.title}
                    </h3>
                    <p className="mt-2 max-w-xl leading-relaxed text-ink-soft">{s.body}</p>
                  </div>
                </li>
              ))}
            </ol>
          </div>
          <div className="mt-12 flex flex-col gap-6 rounded-2xl border border-hairline bg-paper-2 p-7 sm:flex-row sm:items-center sm:justify-between sm:p-9 lg:ml-[33.33%]">
            <div>
              <p className="font-serif text-2xl font-semibold text-ink">Joining a school instead?</p>
              <p className="mt-1.5 text-ink-soft">
                Use the invitation link your school emailed you, or find your school and create your account.
              </p>
            </div>
            <Link href="/onboarding/join" className={`${quietCta} shrink-0`}>
              Join your school <ArrowRight className="h-4 w-4" aria-hidden="true" />
            </Link>
          </div>
        </Container>
      </section>

      {/* ── Schools ──────────────────────────────────────────────────────── */}
      <section id="explore" className="scroll-mt-20 border-y border-hairline bg-paper-2 py-20 sm:py-24">
        <Container>
          <div className="flex flex-col gap-5 sm:flex-row sm:items-end sm:justify-between">
            <div>
              <Eyebrow>Schools</Eyebrow>
              <h2 className="sq-h2 mt-5 text-ink">Schools on SolomonQuest</h2>
              <p className="mt-3 text-ink-soft">Visit a school's page to see its programs and apply.</p>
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
                        <span className="block text-sm text-ink-soft">Programs and applications</span>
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
              <p className="mt-3 font-serif text-xl text-ink">No schools listed yet</p>
              <p className="mt-1 text-sm text-ink-soft">Schools that publish a public page will appear here.</p>
            </div>
          )}
        </Container>
      </section>

      {/* ── FAQ ──────────────────────────────────────────────────────────── */}
      <section id="faq" className="scroll-mt-20 bg-paper py-20 sm:py-28">
        <Container className="grid gap-12 lg:grid-cols-12">
          <div className="lg:col-span-4">
            <Eyebrow>Questions</Eyebrow>
            <h2 className="sq-h2 mt-5 text-ink">Good questions, plain answers.</h2>
            <p className="mt-5 text-ink-soft">
              Something else on your mind? The{" "}
              <Link href="/help" className={inlineLink}>
                help center
              </Link>{" "}
              has step-by-step guides for every role.
            </p>
          </div>
          <div className="border-t border-hairline lg:col-span-8">
            {FAQ.map((f) => (
              <details key={f.q} className="sq-faq group border-b border-hairline">
                <summary className="flex min-h-[4.25rem] cursor-pointer items-center justify-between gap-6 py-5 text-left font-serif text-[1.3rem] font-semibold leading-snug text-ink transition-colors hover:text-gold-ink sm:text-[1.45rem]">
                  {f.q}
                  <span className="sq-faq-icon flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-hairline text-gold-ink transition-transform duration-300">
                    <Plus className="h-4 w-4" aria-hidden="true" />
                  </span>
                </summary>
                <p className="max-w-2xl pb-7 pr-12 leading-relaxed text-ink-soft">{f.a}</p>
              </details>
            ))}
          </div>
        </Container>
      </section>

      {/* ── About / attribution ──────────────────────────────────────────── */}
      <section aria-labelledby="about-heading" className="border-t border-hairline bg-paper-2 py-20 sm:py-24">
        <Container className="grid items-center gap-10 md:grid-cols-[auto_1fr] md:gap-14">
          <div className="relative mx-auto flex h-40 w-40 items-center justify-center rounded-full bg-[#141d33] shadow-[0_30px_60px_-30px_rgba(20,29,51,0.6)] ring-1 ring-[#c9a054]/40 sm:h-48 sm:w-48 md:mx-0">
            <span aria-hidden="true" className="absolute inset-2.5 rounded-full border border-[#c9a054]/30" />
            <BrandSymbol className="h-20 w-20 text-[#f4efe3] sm:h-24 sm:w-24" />
          </div>
          <div className="max-w-2xl">
            <Eyebrow>About</Eyebrow>
            <h2
              id="about-heading"
              className="mt-5 font-serif text-[clamp(1.75rem,1.4rem+1.4vw,2.5rem)] font-medium leading-tight text-ink"
            >
              Made by a school, for schools.
            </h2>
            <p className="mt-4 leading-relaxed text-ink-soft">
              SolomonQuest is a platform by Harvest School of Ministries and Missions (HSMM), which runs its own courses
              and admissions on it. It is named for Solomon, who asked for wisdom:{" "}
              <span className="font-serif text-lg italic text-ink">
                &ldquo;Wisdom is the principal thing; therefore get wisdom.&rdquo;
              </span>{" "}
              <span className="whitespace-nowrap text-sm">(Proverbs 4:7)</span>
            </p>
            {hsmm && (
              <Link href={`/${hsmm.slug}`} className={`${inlineLink} mt-5 inline-flex items-center gap-1.5`}>
                Visit HSMM on SolomonQuest <ArrowUpRight className="h-4 w-4" aria-hidden="true" />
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
            <Eyebrow onNight>Begin</Eyebrow>
            <h2 className="sq-h2 mt-5">Give your school the home it deserves.</h2>
            <p className="sq-lead mt-5 text-[#b8bdc8]">
              Send your request today. Once it's approved, you can add your branding, programs and people at your own
              pace.
            </p>
          </div>
          <div className="flex flex-col gap-3 sm:flex-row lg:shrink-0">
            <Link href="/auth/register" className={goldCta}>
              Create your school <ArrowRight className="h-4 w-4" aria-hidden="true" />
            </Link>
            <Link href="/onboarding/join" className={nightCta}>
              Join your school
            </Link>
          </div>
        </Container>
      </section>
    </PublicLayout>
  );
}
