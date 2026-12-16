import type { ReactNode } from "react";
import { IconArrowLeft, IconArrowRight, IconChevronDown, IconMail } from "@tabler/icons-react";

import { LanguageSwitcher } from "../components/LanguageSwitcher";
import { useI18n } from "../i18n";
import {
  LEGAL_CHROME,
  LEGAL_CONTACT_EMAIL,
  LEGAL_DOCS,
  type LegalBlock,
  type LegalDocSlug,
} from "../legal/content";
import { cn } from "@/lib/utils";

/**
 * Inline forms supported in legal copy: `**bold**`, `` `code` `` and
 * `[label](href)`. Internal hrefs (site paths, `mailto:`) stay in the same
 * tab; `http(s)` links open in a new one.
 */
const INLINE_PATTERN = /\*\*([^*]+)\*\*|\[([^\]]+)\]\(([^)]+)\)|`([^`]+)`/g;

function InlineText({ text }: { text: string }) {
  const nodes: ReactNode[] = [];
  let last = 0;
  let key = 0;
  INLINE_PATTERN.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = INLINE_PATTERN.exec(text)) !== null) {
    if (match.index > last) nodes.push(text.slice(last, match.index));
    if (match[1] !== undefined) {
      nodes.push(
        <strong key={key++} className="font-semibold text-foreground">
          {match[1]}
        </strong>,
      );
    } else if (match[2] !== undefined) {
      const href = match[3];
      const external = /^https?:\/\//.test(href);
      nodes.push(
        <a
          key={key++}
          href={href}
          {...(external ? { target: "_blank", rel: "noopener noreferrer" } : {})}
          className="font-medium text-foreground underline decoration-foreground/30 underline-offset-2 hover:decoration-foreground"
        >
          {match[2]}
        </a>,
      );
    } else {
      nodes.push(
        <code
          key={key++}
          className="rounded bg-muted px-1 py-0.5 font-mono text-[0.85em] text-foreground"
        >
          {match[4]}
        </code>,
      );
    }
    last = match.index + match[0].length;
  }
  if (last < text.length) nodes.push(text.slice(last));
  return <>{nodes}</>;
}

function LegalBlockView({ block }: { block: LegalBlock }) {
  switch (block.kind) {
    case "p":
      return (
        <p className="text-sm leading-7 text-foreground/85">
          <InlineText text={block.text} />
        </p>
      );
    case "h3":
      return (
        <h3 className="pt-1 font-heading text-sm font-bold text-foreground">
          <InlineText text={block.text} />
        </h3>
      );
    case "ul":
      return (
        <ul className="list-disc space-y-1.5 pl-5 text-sm leading-7 text-foreground/85 marker:text-muted-foreground/60">
          {block.items.map((item, index) => (
            <li key={index} className="pl-1">
              <InlineText text={item} />
            </li>
          ))}
        </ul>
      );
    case "note":
      return (
        <aside className="rounded-2xl border border-border/60 bg-muted/60 p-4 text-xs leading-relaxed text-foreground/85">
          <InlineText text={block.text} />
        </aside>
      );
  }
}

/** Locale-formatted calendar date, pinned to UTC so the ISO day never shifts. */
function formatDate(iso: string, localeTag: string): string {
  return new Intl.DateTimeFormat(localeTag, {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(`${iso}T00:00:00Z`));
}

function SectionNumber({ index }: { index: number }) {
  return (
    <span aria-hidden="true" className="text-xs font-semibold tabular-nums text-muted-foreground">
      {String(index + 1).padStart(2, "0")}
    </span>
  );
}

/**
 * Public legal document page (`/privacy`, `/terms`).
 *
 * Bilingual through the app i18n context; content lives in `legal/content.ts`.
 * Sticky table of contents on desktop, collapsible on mobile, printed clean
 * (chrome and navigation carry `print:hidden`).
 */
export function LegalPage({ slug }: { slug: LegalDocSlug }) {
  const { locale, localeTag, t } = useI18n();
  const doc = LEGAL_DOCS[locale][slug];
  const chrome = LEGAL_CHROME[locale];
  const otherSlug: LegalDocSlug = slug === "privacy" ? "terms" : "privacy";
  const otherDoc = LEGAL_DOCS[locale][otherSlug];
  const updated = formatDate(doc.updated, localeTag);
  const effective = formatDate(doc.effective, localeTag);

  return (
    <div className="flex min-h-screen flex-col bg-background pb-[env(safe-area-inset-bottom)]">
      <header className="sticky top-0 z-50 border-b border-border/60 bg-background/85 backdrop-blur-xl print:hidden">
        <div className="mx-auto flex w-full max-w-5xl items-center justify-between gap-3 px-4 py-3">
          <a href="/" className="inline-flex items-center gap-2" aria-label={chrome.backHome}>
            <img
              src="/logo-mark.png"
              alt=""
              width={512}
              height={512}
              className="h-7 w-7 shrink-0 rounded-[7px]"
            />
            <span className="font-heading text-lg font-extrabold tracking-tight text-foreground">
              gpot
            </span>
          </a>
          <div className="flex items-center gap-3">
            <nav className="hidden items-center gap-5 font-heading text-sm font-semibold sm:flex">
              <a
                href="/privacy-policy"
                aria-current={slug === "privacy" ? "page" : undefined}
                className={cn(
                  slug === "privacy"
                    ? "text-foreground"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                {chrome.privacyLabel}
              </a>
              <a
                href="/terms-of-service"
                aria-current={slug === "terms" ? "page" : undefined}
                className={cn(
                  slug === "terms"
                    ? "text-foreground"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                {chrome.termsLabel}
              </a>
            </nav>
            <LanguageSwitcher />
          </div>
        </div>
      </header>

      <main className="mx-auto w-full max-w-5xl flex-1 px-4 py-8 sm:py-12 print:max-w-none print:px-0">
        <div className="space-y-2">
          <span className="font-heading text-xs font-bold tracking-wider text-primary uppercase">
            {doc.eyebrow}
          </span>
          <h1 className="font-heading text-3xl font-extrabold tracking-tight text-foreground sm:text-4xl">
            {doc.title}
          </h1>
          <p className="max-w-2xl text-sm leading-relaxed text-muted-foreground">{doc.subtitle}</p>
          <dl className="flex flex-wrap gap-x-5 gap-y-1 pt-1 text-xs text-muted-foreground">
            <div className="flex items-baseline gap-1.5">
              <dt className="font-heading font-bold text-foreground/80">{chrome.updatedLabel}</dt>
              <dd>
                <time dateTime={doc.updated}>{updated}</time>
              </dd>
            </div>
            <div className="flex items-baseline gap-1.5">
              <dt className="font-heading font-bold text-foreground/80">{chrome.effectiveLabel}</dt>
              <dd>
                <time dateTime={doc.effective}>{effective}</time>
              </dd>
            </div>
          </dl>
        </div>

        <div className="mt-8 grid grid-cols-1 gap-8 lg:grid-cols-[220px_minmax(0,1fr)] lg:gap-12">
          <aside className="hidden lg:block print:hidden">
            <nav
              aria-label={chrome.onThisPage}
              className="sticky top-24 max-h-[calc(100vh-8rem)] overflow-y-auto pr-2"
            >
              <p className="mb-2 font-heading text-xs font-bold tracking-wider text-muted-foreground uppercase">
                {chrome.onThisPage}
              </p>
              <ol className="space-y-1 border-l border-border pl-3">
                {doc.sections.map((section, index) => (
                  <li key={section.id}>
                    <a
                      href={`#${section.id}`}
                      className="block py-0.5 text-xs leading-5 text-muted-foreground hover:text-foreground"
                    >
                      <span className="mr-1.5 tabular-nums text-muted-foreground/60">
                        {String(index + 1).padStart(2, "0")}
                      </span>
                      {section.heading}
                    </a>
                  </li>
                ))}
              </ol>
            </nav>
          </aside>

          <div className="min-w-0">
            <details className="group mb-6 rounded-2xl bg-muted/50 p-4 lg:hidden print:hidden">
              <summary className="flex cursor-pointer list-none items-center justify-between gap-2 font-heading text-sm font-bold text-foreground [&::-webkit-details-marker]:hidden">
                <span>{chrome.onThisPage}</span>
                <IconChevronDown
                  size={18}
                  className="shrink-0 text-muted-foreground transition-[rotate] duration-(--duration-ui) ease-(--ease-out) group-open:rotate-180 motion-reduce:transition-none"
                />
              </summary>
              <ol className="mt-3 space-y-1.5 border-l border-border pl-3">
                {doc.sections.map((section, index) => (
                  <li key={section.id}>
                    <a
                      href={`#${section.id}`}
                      className="block text-xs leading-5 text-muted-foreground hover:text-foreground"
                    >
                      <span className="mr-1.5 tabular-nums text-muted-foreground/60">
                        {String(index + 1).padStart(2, "0")}
                      </span>
                      {section.heading}
                    </a>
                  </li>
                ))}
              </ol>
            </details>

            <article className="space-y-8">
              {doc.sections.map((section, index) => (
                <section
                  key={section.id}
                  id={section.id}
                  className="scroll-mt-24 space-y-3 border-t border-border/60 pt-6 first:border-t-0 first:pt-0"
                >
                  <h2 className="flex items-baseline gap-2 font-heading text-lg font-bold tracking-tight text-foreground">
                    <SectionNumber index={index} />
                    <span>{section.heading}</span>
                  </h2>
                  {section.blocks.map((block, blockIndex) => (
                    <LegalBlockView key={blockIndex} block={block} />
                  ))}
                </section>
              ))}
            </article>

            <section className="mt-10 rounded-3xl border border-border/60 bg-card p-5 shadow-xs">
              <div className="flex items-center gap-2.5">
                <span className="grid size-9 place-items-center rounded-full bg-accent text-accent-foreground">
                  <IconMail size={18} />
                </span>
                <h2 className="font-heading text-base font-bold text-foreground">
                  {chrome.contactTitle}
                </h2>
              </div>
              <p className="mt-3 text-sm leading-relaxed text-muted-foreground">
                {chrome.contactBody}
              </p>
              <a
                href={`mailto:${LEGAL_CONTACT_EMAIL}`}
                className="mt-1.5 inline-block font-heading text-sm font-bold text-foreground underline decoration-border underline-offset-4 hover:decoration-foreground"
              >
                {LEGAL_CONTACT_EMAIL}
              </a>
            </section>

            <a
              href={`/${otherSlug === "privacy" ? "privacy-policy" : "terms-of-service"}`}
              className="mt-4 flex items-center justify-between gap-3 rounded-2xl bg-muted/50 px-4 py-3 transition-[background-color] duration-(--duration-fast) ease-(--ease-out) hover:bg-secondary-container/50 print:hidden"
            >
              <span className="space-y-0.5">
                <span className="block font-heading text-xs font-bold tracking-wider text-muted-foreground uppercase">
                  {chrome.alsoRead}
                </span>
                <span className="block font-heading text-sm font-bold text-foreground">
                  {otherDoc.title}
                </span>
              </span>
              <IconArrowRight size={18} className="shrink-0 text-muted-foreground" />
            </a>
          </div>
        </div>
      </main>

      <footer className="mx-auto w-full max-w-5xl space-y-4 px-4 pt-6 pb-8 text-muted-foreground print:hidden">
        <nav className="flex flex-wrap gap-x-4 gap-y-2 font-heading text-xs font-semibold">
          <a className="inline-flex items-center gap-1 text-foreground hover:underline" href="/">
            <IconArrowLeft size={13} className="shrink-0" />
            {chrome.backHome}
          </a>
          <a className="text-foreground hover:underline" href="/privacy-policy">
            {chrome.privacyLabel}
          </a>
          <a className="text-foreground hover:underline" href="/terms-of-service">
            {chrome.termsLabel}
          </a>
          <a className="text-foreground hover:underline" href="/login">
            {t.common.signIn}
          </a>
        </nav>
        <div className="space-y-1 text-xs leading-relaxed">
          <p>{t.landing.footer.copyright(new Date().getFullYear())}</p>
          <p className="text-muted-foreground/80">{t.landing.footer.trademark}</p>
        </div>
      </footer>
    </div>
  );
}
