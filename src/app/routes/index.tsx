import type { ComponentType, ReactNode } from "react";
import { createFileRoute } from "@tanstack/react-router";
import {
  IconArrowDown,
  IconArrowRight,
  IconBrandGooglePhotos,
  IconChevronDown,
  IconCircleCheck,
  IconCloudCheck,
  IconCloudDownload,
  IconCloudOff,
  IconDeviceMobile,
  IconDevices,
  IconExternalLink,
  IconEye,
  IconFileZip,
  IconFolder,
  IconLayoutGrid,
  IconMessage,
  IconPhoto,
  IconPhotoScan,
  IconSearch,
  IconShare,
  IconShieldLock,
  IconTrash,
  IconVideo,
} from "@tabler/icons-react";

import { LanguageSwitcher } from "../components/LanguageSwitcher";
import { RotatingHeadline } from "../components/landing/RotatingHeadline";
import { SampleAlbumLink } from "../components/landing/SampleAlbumLink";
import { DEFAULT_LOCALE, getMessages, useI18n } from "../i18n";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { pricePhoto, priceVideo, type RateCardPrices } from "../../billing/pricing";

export const Route = createFileRoute("/")({
  // Prerendered at build time: static content, no data fetching, no bindings.
  staticData: { prerender: true },
  head: ({ match }) => ({
    meta: [
      {
        name: "description",
        content: getMessages(match.context.lang ?? DEFAULT_LOCALE).meta.landingDescription,
      },
    ],
  }),
  component: LandingPage,
});

/**
 * Published rate card, snapshotted for the public page.
 *
 * This page is prerendered, so it cannot read the live card out of D1. The
 * numbers below mirror `rate_cards` v4 (migration `0009_v4_rate_card.sql`) and
 * `docs/pricing-reference.md`; when an admin edits the card, update this
 * constant in the same change or the marketing page will quote prices the
 * portal no longer charges.
 *
 * The photo rates and video rates are NOT hardcoded — they run through the real
 * engine (`pricePhoto`, `priceVideo`), so the arithmetic on this page cannot
 * drift from the quotes the portal issues.
 */
const PUBLISHED_CARD: RateCardPrices = {
  photoBucket1Idr: 12,
  photoBucket2Idr: 25,
  photoBucket3Idr: 50,
  photoBucket4Idr: 100,
  videoPerMinuteIdr: 20,
  videoCeilingPerGbIdr: 1_500,
  fixedJobFeeIdr: 0,
  bytesFreeGb: 0,
  bytesBracket1Gb: 30,
  bytesBracket2Gb: 100,
  bytesBracket3Gb: 400,
  bytesRate1Idr: 6_000,
  bytesRate2Idr: 3_000,
  bytesRate3Idr: 2_000,
  bytesRate4Idr: 750,
};

const numberFormat = new Intl.NumberFormat("id-ID", { maximumFractionDigits: 0 });

function rupiah(amount: number): string {
  return `Rp ${numberFormat.format(amount)}`;
}

const PHOTO_RATES = [
  {
    label: "≤ 4 MP",
    price: rupiah(pricePhoto(2000, 2000, PUBLISHED_CARD)),
    noteKey: "bucket1" as const,
  },
  {
    label: "4–14 MP",
    price: rupiah(pricePhoto(4000, 3000, PUBLISHED_CARD)),
    noteKey: "bucket2" as const,
  },
  {
    label: "14–36 MP",
    price: rupiah(pricePhoto(6000, 4000, PUBLISHED_CARD)),
    noteKey: "bucket3" as const,
  },
  {
    label: "> 36 MP",
    price: rupiah(pricePhoto(8000, 6000, PUBLISHED_CARD)),
    noteKey: "bucket4" as const,
  },
];

const VIDEO_RATES = [
  {
    label: "≤ 720p",
    price: rupiah(priceVideo(1280, 720, 60_000, PUBLISHED_CARD)),
  },
  {
    label: "721–2159p",
    price: rupiah(priceVideo(1920, 1080, 60_000, PUBLISHED_CARD)),
  },
  {
    label: "≥ 2160p",
    price: rupiah(priceVideo(3840, 2160, 60_000, PUBLISHED_CARD)),
  },
];

/**
 * Gradient stand-in for a photo thumbnail: warm theme-token duotones read as
 * photography at thumbnail size without shipping an image asset or hotlinking
 * one — the page prerenders with no network fetches.
 */
const TILE_TONES = [
  "from-secondary-container to-primary/50", // golden hour
  "from-tertiary-container to-accent-foreground/35", // forest
  "from-muted to-secondary-container", // sand
  "from-accent to-tertiary-container", // mint
] as const;

function GradientTile({ tone, sun, cloud }: { tone: number; sun?: boolean; cloud?: boolean }) {
  return (
    <div
      aria-hidden="true"
      className={cn("relative size-full bg-gradient-to-br", TILE_TONES[tone % TILE_TONES.length])}
    >
      {sun ? (
        <span className="absolute top-[18%] right-[14%] aspect-square w-[11%] rounded-full bg-background/70" />
      ) : null}
      {cloud ? (
        <IconCloudCheck size={14} className="absolute right-1.5 bottom-1.5 text-foreground/80" />
      ) : null}
    </div>
  );
}

/** 3-row photo collage placeholder shared by the hero and client-side previews. */
function AlbumMosaicGrid({ className }: { className?: string }) {
  return (
    <div className={cn("grid auto-rows-[3.25rem] grid-cols-4 gap-1.5 overflow-hidden", className)}>
      <div className="col-span-2 row-span-2 overflow-hidden">
        <GradientTile tone={0} cloud />
      </div>
      <div className="col-span-2 overflow-hidden">
        <GradientTile tone={2} sun cloud />
      </div>
      <div className="row-span-2 overflow-hidden">
        <GradientTile tone={1} cloud />
      </div>
      <div className="overflow-hidden">
        <GradientTile tone={3} cloud />
      </div>
      <div className="overflow-hidden">
        <GradientTile tone={3} cloud />
      </div>
      <div className="overflow-hidden">
        <GradientTile tone={2} cloud />
      </div>
      <div className="overflow-hidden">
        <GradientTile tone={0} cloud />
      </div>
    </div>
  );
}

/** Section label + heading, repeated eight times below. */
function SectionHeading({
  eyebrow,
  title,
  children,
}: {
  eyebrow: string;
  title: string;
  children?: ReactNode;
}) {
  return (
    <div className="space-y-1">
      <span className="font-heading text-xs font-bold tracking-wider text-primary uppercase">
        {eyebrow}
      </span>
      <h2 className="font-heading text-2xl font-extrabold tracking-tight text-foreground">
        {title}
      </h2>
      {children}
    </div>
  );
}
/**
 * Link styled as a button.
 *
 * Deliberately NOT the shared `Button`: Base UI's `useButton` assumes a native
 * `<button>` and dev-errors when `render` swaps in an anchor ("expected a
 * native <button> because nativeButton is true"), and the shared component
 * exposes no way to pass `nativeButton: false` — the same limitation recorded
 * in `ui/dialog.tsx` for `DialogCloseLink`. Composing the exported
 * `buttonVariants` gives the identical look with honest link semantics.
 *
 * The `data-slot` attribute is what the base layer in `index.css` uses to treat
 * an anchor as a control (no text selection, no iOS long-press callout).
 *
 * Every CTA carries the M3-Expressive press morph: the resting pill squares
 * off to `rounded-md` while pressed (the radius transition lives in the
 * shared `buttonVariants` list, so anchor and `<button>` CTAs morph
 * identically).
 */
function CtaLink({
  href,
  variant = "default",
  className,
  children,
}: {
  href: string;
  variant?: "default" | "secondary" | "outline" | "ghost";
  className?: string;
  children: ReactNode;
}) {
  return (
    <a
      href={href}
      data-slot="cta-link"
      className={cn(buttonVariants({ variant }), "active:rounded-md", className)}
    >
      {children}
    </a>
  );
}

/** A rate: label above, price, unit below — used by the pricing grids. */
function RateCell({
  label,
  price,
  note,
  className,
}: {
  label: string;
  price: string;
  note: string;
  className?: string;
}) {
  return (
    <div className={cn("flex flex-col justify-between gap-1 p-2 sm:p-3 text-center", className)}>
      <span className="font-heading text-[10px] font-bold tracking-tight text-muted-foreground uppercase">
        {label}
      </span>
      <span className="font-heading text-sm font-extrabold leading-tight text-foreground">
        {price}
      </span>
      <span className="text-[10px] text-muted-foreground">{note}</span>
    </div>
  );
}

/** One line of the trust list in the privacy section. */
function Commitment({
  icon: Icon,
  title,
  children,
}: {
  icon: ComponentType<{ size?: number | string; className?: string }>;
  title: string;
  children: ReactNode;
}) {
  return (
    <li className="flex items-start gap-3">
      <span className="mt-0.5 grid size-8 shrink-0 place-items-center rounded-full bg-accent text-accent-foreground">
        <Icon size={17} />
      </span>
      <span className="space-y-0.5">
        <span className="block font-heading text-sm font-bold text-foreground">{title}</span>
        <span className="block text-xs leading-relaxed text-muted-foreground">{children}</span>
      </span>
    </li>
  );
}

const STEP_TONES = [
  "bg-muted text-foreground",
  "bg-secondary-container text-on-secondary-container",
  "bg-accent text-accent-foreground",
] as const;

const PILLAR_ICONS = [IconCloudOff, IconLayoutGrid, IconDevices] as const;
const CLIENT_FEATURE_ICONS = [IconPhotoScan, IconCloudDownload, IconDeviceMobile] as const;
const COMMITMENT_ICONS = [IconEye, IconTrash, IconCircleCheck] as const;

function LandingPage() {
  const { t } = useI18n();
  const l = t.landing;

  return (
    // `viewport-fit=cover` is a document-level meta (see `routes/__root.tsx`),
    // so it applies here too. Without the bottom padding the footer sits under
    // the home indicator. Resolves to 0 where `env()` is 0, so desktop is
    // unchanged. Bottom only — the landscape notch residual is recorded in
    // design D7 and is not something this page can fix on its own.
    <div className="flex min-h-screen flex-col bg-background pb-[env(safe-area-inset-bottom)]">
      <header className="sticky top-0 z-50 border-b border-border/60 bg-background/85 backdrop-blur-xl">
        <div className="mx-auto flex w-full max-w-md items-center justify-between gap-3 px-4 py-3 sm:max-w-2xl lg:max-w-5xl">
          <div className="flex items-center gap-2">
            <span className="font-heading text-[22px] font-extrabold tracking-tight text-foreground">
              gpot
            </span>
          </div>

          <nav className="hidden items-center gap-5 font-heading text-sm font-semibold text-muted-foreground sm:flex">
            <a href="#how" className="hover:text-foreground">
              {l.nav.how}
            </a>
            <a href="#pricing" className="hover:text-foreground">
              {l.nav.pricing}
            </a>
            <a href="#privacy" className="hover:text-foreground">
              {l.nav.privacy}
            </a>
            <a href="#faq" className="hover:text-foreground">
              {l.nav.faq}
            </a>
          </nav>

          <CtaLink
            href="/login"
            variant="ghost"
            className="h-10 shrink-0 rounded-full bg-muted px-5 font-heading text-sm font-bold text-foreground hover:bg-secondary"
          >
            {t.common.signIn}
          </CtaLink>
        </div>
      </header>

      <main className="mx-auto w-full max-w-md flex-1 space-y-12 px-4 py-6 sm:max-w-2xl lg:max-w-5xl">
        {/* ---------------------------------------------------------------- Hero */}
        <section className="space-y-5">
          <h1 className="font-heading text-[32px] font-extrabold leading-[1.15] tracking-tight text-foreground sm:text-5xl">
            {l.hero.headlinePrefix} <RotatingHeadline />
          </h1>

          {/* Before → after: stacked on mobile, left → right from `sm:` up so
              each card stays around `max-w-md` and the bento keeps its square tiles. */}
          <div className="mx-auto grid w-full max-w-md grid-cols-1 gap-3 sm:max-w-none sm:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] sm:items-center lg:gap-5">
            <div className="min-w-0 space-y-3 rounded-2xl bg-card p-4">
              <div className="flex items-center gap-2.5">
                <IconFolder size={18} className="shrink-0" />
                <span className="truncate font-heading text-sm font-bold text-foreground">
                  2025_Marathon_Finish_RAW
                </span>
                <span className="ml-auto shrink-0 text-xs text-muted-foreground">112 GB</span>
              </div>
              <div className="space-y-1.5">
                <div className="divide-y divide-border border-t border-border">
                  {[
                    { name: "photos.zip.001", size: "4 GB", icon: IconFileZip },
                    { name: "photo_002.jpg", size: "24 MB", icon: IconPhoto },
                    { name: "video_003.mp4", size: "1.2 GB", icon: IconVideo },
                  ].map(({ name, size, icon: Icon }) => (
                    <div
                      key={name}
                      className="flex items-center gap-2 py-1.5 text-xs font-medium text-foreground"
                    >
                      <Icon size={15} className="shrink-0 text-muted-foreground" />
                      <span className="truncate">{name}</span>
                      <span className="ml-auto shrink-0 text-[10px] text-muted-foreground">
                        {size}
                      </span>
                    </div>
                  ))}
                </div>
                <div className="pl-6 text-[10px] font-semibold text-muted-foreground">
                  {l.hero.moreFiles}
                </div>
              </div>
            </div>

            <div className="flex items-center justify-center gap-1.5 py-0.5 text-xs font-semibold text-muted-foreground sm:flex-col sm:gap-1 sm:px-1 sm:text-center">
              <IconBrandGooglePhotos size={16} />
              <span className="sm:max-w-[5.5rem] sm:leading-tight lg:max-w-none">
                {l.hero.handoff}
              </span>
              <IconArrowDown size={14} className="sm:hidden" />
              <IconArrowRight size={14} className="hidden sm:block" />
            </div>

            <div className="min-w-0 space-y-3 rounded-2xl bg-card p-4">
              <div className="flex items-center justify-between gap-2 px-1">
                <div className="min-w-0">
                  <span className="block truncate font-heading text-sm font-bold text-foreground">
                    {l.hero.sampleAlbumTitle}
                  </span>
                  <span className="block truncate text-[10px] text-muted-foreground">
                    {l.hero.sampleAlbumMeta}
                  </span>
                </div>
                <span className="flex shrink-0 items-center gap-2 text-muted-foreground">
                  <IconShare size={19} />
                  <IconMessage size={19} />
                  <IconCloudDownload size={19} />
                </span>
              </div>
              <AlbumMosaicGrid />

              <div className="flex items-center justify-between gap-2 rounded-full bg-accent/60 px-3.5 py-2">
                <span className="flex min-w-0 items-center gap-2 text-xs font-semibold text-accent-foreground">
                  <IconCloudCheck size={16} className="shrink-0 text-accent-foreground" />
                  <span className="truncate">{l.hero.backedUpSuccess}</span>
                </span>
                <span className="shrink-0 font-heading text-xs font-black text-accent-foreground">
                  112 GB
                </span>
              </div>
            </div>
          </div>

          <div className="mx-auto flex max-w-5xl animate-reveal flex-col items-center justify-center gap-7 pt-5 sm:flex-row sm:gap-12 lg:gap-16">
            {l.hero.pillars.map((title, idx) => {
              const Icon = PILLAR_ICONS[idx];
              return (
                <div key={idx} className="flex items-center gap-3.5">
                  <Icon size={28} className="shrink-0 text-primary" stroke={2.25} />
                  <span className="font-heading text-lg font-bold text-foreground sm:text-xl">
                    {title}
                  </span>
                </div>
              );
            })}
          </div>

          <div className="flex justify-center pt-8 pb-4">
            <SampleAlbumLink className="h-12 w-fit rounded-full bg-primary px-7 font-heading text-base font-bold text-primary-foreground shadow-lg shadow-primary/20 hover:shadow-xl hover:shadow-primary/30 active:rounded-md">
              {l.hero.cta}
            </SampleAlbumLink>
          </div>
        </section>

        {/* ------------------------------------------------------------ Workflow */}
        <section id="how" className="scroll-mt-20 space-y-4">
          <SectionHeading eyebrow={l.how.eyebrow} title={l.how.title} />
          <div className="grid animate-reveal gap-3 sm:grid-cols-3">
            {l.how.steps.map((step, idx) => (
              <div key={step.n} className="flex items-start gap-3.5 rounded-3xl bg-muted/50 p-4">
                <span
                  className={cn(
                    "grid size-11 shrink-0 place-items-center rounded-2xl font-heading text-lg font-black",
                    STEP_TONES[idx % STEP_TONES.length],
                  )}
                >
                  {step.n}
                </span>
                <span className="space-y-1">
                  <span className="block font-heading text-base font-bold text-foreground">
                    {step.title}
                  </span>
                  <span className="block text-xs leading-relaxed text-muted-foreground">
                    {step.body}
                  </span>
                </span>
              </div>
            ))}
          </div>
        </section>

        {/* ------------------------------------------------------------- Pricing */}
        <section id="pricing" className="scroll-mt-20 space-y-4">
          <SectionHeading eyebrow={l.pricing.eyebrow} title={l.pricing.title}>
            <p className="text-sm text-muted-foreground">{l.pricing.subtitle}</p>
          </SectionHeading>

          <div className="animate-reveal divide-y divide-border/60 rounded-4xl bg-muted/50 overflow-hidden">
            <div className="p-4 sm:p-5 space-y-2.5">
              <span className="block font-heading text-sm font-bold text-foreground">
                {l.pricing.photosHeading}
              </span>
              <div className="grid grid-cols-4 divide-x divide-border/60">
                {PHOTO_RATES.map((rate) => (
                  <RateCell
                    key={rate.label}
                    label={rate.label}
                    price={rate.price}
                    note={l.pricing.photoNotes[rate.noteKey]}
                  />
                ))}
              </div>
            </div>

            <div className="p-4 sm:p-5 space-y-2.5">
              <span className="block font-heading text-sm font-bold text-foreground">
                {l.pricing.videoHeading}
              </span>
              <div className="grid grid-cols-3 divide-x divide-border/60">
                {VIDEO_RATES.map((rate) => (
                  <RateCell
                    key={rate.label}
                    label={rate.label}
                    price={rate.price}
                    note={l.pricing.videoNote}
                  />
                ))}
              </div>
              <p className="text-xs leading-relaxed text-muted-foreground/70 pt-0.5">
                {l.pricing.videoCapNote(rupiah(PUBLISHED_CARD.videoCeilingPerGbIdr))}
              </p>
            </div>
          </div>

          {/* ---------------------------- Versus other delivery platforms */}
          <div className="animate-reveal space-y-4 rounded-4xl bg-muted/50 p-4 sm:p-5">
            <div className="space-y-1">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="block font-heading text-sm font-bold text-foreground">
                  {l.pricing.vsHeading}
                </span>
                <span className="rounded-full bg-accent/80 px-2.5 py-0.5 font-heading text-[11px] font-semibold text-accent-foreground">
                  {l.pricing.vsBadge}
                </span>
              </div>
              <p className="text-xs leading-relaxed text-muted-foreground">{l.pricing.vsIntro}</p>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {l.pricing.platforms.map((platform) => (
                <div
                  key={platform.name}
                  className={cn(
                    "relative flex flex-col justify-between rounded-3xl p-4 sm:p-4.5 transition-[background-color,border-color]",
                    platform.isHero
                      ? "border-2 border-primary/40 bg-card shadow-sm hover:border-primary/60"
                      : "border border-destructive/20 bg-destructive/[0.04] hover:border-destructive/30 hover:bg-destructive/[0.07]",
                  )}
                >
                  <div>
                    <div className="flex items-center justify-between gap-1.5">
                      <div className="flex items-center gap-1 min-w-0">
                        <span className="truncate font-heading text-sm font-extrabold text-foreground">
                          {platform.name}
                        </span>
                        {platform.url ? (
                          <a
                            href={platform.url}
                            target="_blank"
                            rel="noreferrer"
                            className="shrink-0 text-muted-foreground hover:text-foreground transition-colors"
                            title={l.pricing.labels.visitSite(platform.name)}
                            aria-label={l.pricing.labels.visitSite(platform.name)}
                          >
                            <IconExternalLink size={12} />
                          </a>
                        ) : null}
                      </div>
                      <span
                        className={cn(
                          "shrink-0 rounded-full px-2 py-0.5 font-heading text-[9px] font-bold tracking-tight uppercase",
                          platform.isHero
                            ? "bg-primary text-primary-foreground"
                            : "bg-muted text-muted-foreground",
                        )}
                      >
                        {platform.badge}
                      </span>
                    </div>
                    <p className="mt-0.5 text-[10px] text-muted-foreground">{platform.category}</p>

                    <div
                      className={cn(
                        "mt-3 space-y-0.5 rounded-2xl p-2.5 text-center",
                        platform.isHero
                          ? "border border-primary/20 bg-primary/10"
                          : "border border-destructive/10 bg-destructive/[0.025]",
                      )}
                    >
                      <div
                        className={cn(
                          "font-heading text-base font-black tracking-tight",
                          platform.isHero ? "text-primary" : "text-destructive",
                        )}
                      >
                        {platform.pricingPrimary}
                      </div>
                      <div className="text-[10px] text-muted-foreground">
                        {platform.pricingSecondary}
                      </div>
                    </div>

                    <div
                      className={cn(
                        "mt-3 space-y-2 border-t pt-2.5 text-xs",
                        platform.isHero ? "border-border/60" : "border-destructive/15",
                      )}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <span className="text-[11px] text-muted-foreground">
                          {l.pricing.labels.model}
                        </span>
                        <span className="text-right text-[11px] font-semibold text-foreground">
                          {platform.billingModel}
                        </span>
                      </div>
                      <div className="flex items-start justify-between gap-2">
                        <span className="text-[11px] text-muted-foreground">
                          {l.pricing.labels.offSeasonBill}
                        </span>
                        <span
                          className={cn(
                            "text-right text-[11px] font-semibold",
                            platform.isHero
                              ? "text-accent-foreground font-bold"
                              : "text-destructive",
                          )}
                        >
                          {platform.offSeasonCost}
                        </span>
                      </div>
                      <div className="flex items-start justify-between gap-2">
                        <span className="text-[11px] text-muted-foreground">
                          {l.pricing.labels.albumRetention}
                        </span>
                        <div className="text-right">
                          <span className="block text-[11px] font-semibold text-foreground">
                            {platform.retention}
                          </span>
                          {platform.retentionNote ? (
                            <span className="block text-[9px] text-muted-foreground">
                              {platform.retentionNote}
                            </span>
                          ) : null}
                        </div>
                      </div>
                      <div className="flex items-start justify-between gap-2">
                        <span className="text-[11px] text-muted-foreground">
                          {l.pricing.labels.video4k}
                        </span>
                        <span className="text-right text-[11px] font-semibold text-foreground">
                          {platform.videoSupport}
                        </span>
                      </div>
                      <div className="flex items-start justify-between gap-2">
                        <span className="text-[11px] text-muted-foreground">
                          {l.pricing.labels.clientQuota}
                        </span>
                        <span className="text-right text-[11px] font-semibold text-foreground">
                          {platform.clientStorageQuota}
                        </span>
                      </div>
                      <div
                        className={cn(
                          "flex items-start justify-between gap-2 border-t pt-1.5",
                          platform.isHero ? "border-border/40" : "border-destructive/15",
                        )}
                      >
                        <div>
                          <span className="block text-[11px] font-medium text-foreground">
                            {l.pricing.labels.typicalShoot}
                          </span>
                          <span className="block text-[9px] text-muted-foreground">
                            {l.pricing.labels.typicalShootSub}
                          </span>
                        </div>
                        <div className="text-right">
                          <span
                            className={cn(
                              "block font-heading text-[11px] font-bold",
                              platform.isHero
                                ? "text-accent-foreground font-extrabold"
                                : "text-foreground",
                            )}
                          >
                            {platform.typicalShoot}
                          </span>
                          {platform.typicalShootNote ? (
                            <span className="block text-[9px] text-muted-foreground">
                              {platform.typicalShootNote}
                            </span>
                          ) : null}
                        </div>
                      </div>
                    </div>
                  </div>

                  <p
                    className={cn(
                      "mt-3 border-t pt-2 text-[10px] leading-relaxed text-muted-foreground",
                      platform.isHero ? "border-border/40" : "border-destructive/15",
                    )}
                  >
                    {platform.summary}
                  </p>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* ------------------------------------------------------------ Closing */}
        <section className="animate-reveal space-y-4 rounded-4xl bg-primary p-6 text-center text-primary-foreground">
          <h2 className="font-heading text-2xl font-extrabold tracking-tight">{l.closing.title}</h2>
          <p className="mx-auto max-w-md text-sm opacity-90">{l.closing.subtitle}</p>
          <div className="flex justify-center">
            <SampleAlbumLink className="h-12 w-fit rounded-full bg-background px-7 font-heading text-base font-bold text-foreground hover:bg-background/90 active:rounded-md">
              {l.closing.cta}
            </SampleAlbumLink>
          </div>
        </section>

        {/* ------------------------------------------------- What the client sees */}
        <section className="space-y-3">
          <SectionHeading eyebrow={l.clientSide.eyebrow} title={l.clientSide.title}>
            <p className="text-sm text-muted-foreground">{l.clientSide.subtitle}</p>
          </SectionHeading>

          <div className="animate-reveal rounded-4xl bg-muted/50 p-4 sm:p-6 lg:p-8">
            <div className="grid items-center gap-6 lg:grid-cols-2 lg:items-stretch lg:gap-8">
              {/* A phone screen, so it stays phone-sized on every viewport. */}
              <div className="mx-auto flex w-full max-w-md flex-col gap-3 rounded-3xl bg-card p-4 shadow-xs lg:h-full">
                <div className="flex items-center justify-between px-1">
                  <div>
                    <span className="block font-heading text-sm font-bold text-foreground">
                      {l.clientSide.phoneTitle}
                    </span>
                    <span className="text-[10px] text-muted-foreground">
                      {l.clientSide.phoneMeta}
                    </span>
                  </div>
                  <span className="flex items-center gap-2 text-muted-foreground">
                    <IconCloudCheck size={19} />
                    <IconSearch size={19} />
                    <IconDeviceMobile size={19} />
                  </span>
                </div>

                <AlbumMosaicGrid className="lg:flex-1 lg:auto-rows-fr lg:grid-rows-3" />

                <div className="flex items-center justify-between rounded-full bg-muted/70 px-3.5 py-2">
                  <span className="flex items-center gap-2 text-xs font-medium text-foreground">
                    <span className="size-2.5 rounded-full bg-accent-foreground" />
                    {l.clientSide.storageLabel}
                  </span>
                  <span className="font-heading text-xs font-black text-accent-foreground">
                    {l.clientSide.storageValue}
                  </span>
                </div>
              </div>

              <div className="grid gap-2.5 sm:grid-cols-3 lg:h-full lg:grid-cols-1 lg:gap-3">
                {l.clientSide.features.map(({ title, body }, idx) => {
                  const Icon = CLIENT_FEATURE_ICONS[idx];
                  return (
                    <div
                      key={idx}
                      className="flex items-start gap-3 rounded-2xl bg-card p-4 shadow-xs"
                    >
                      <span className="grid size-9 shrink-0 place-items-center rounded-full bg-secondary-container text-on-secondary-container">
                        <Icon size={18} />
                      </span>
                      <span className="space-y-0.5">
                        <span className="block font-heading text-sm font-bold text-foreground">
                          {title}
                        </span>
                        <span className="block text-xs leading-relaxed text-muted-foreground">
                          {body}
                        </span>
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        </section>

        {/* ------------------------------------------------------------- Privacy */}
        <section id="privacy" className="scroll-mt-20 space-y-3">
          <SectionHeading eyebrow={l.privacy.eyebrow} title={l.privacy.title}>
            <p className="text-sm leading-relaxed text-muted-foreground">{l.privacy.intro}</p>
          </SectionHeading>

          <div className="animate-reveal space-y-3 rounded-4xl bg-muted/50 p-5">
            <div className="flex items-center gap-2">
              <span className="grid size-9 place-items-center rounded-full bg-accent text-accent-foreground">
                <IconShieldLock size={19} />
              </span>
              <span className="font-heading text-sm font-bold text-foreground">
                {l.privacy.boxHeading}
              </span>
            </div>
            <ul className="space-y-3">
              {l.privacy.commitments.map((item, idx) => (
                <Commitment key={idx} icon={COMMITMENT_ICONS[idx]} title={item.title}>
                  {item.body}
                </Commitment>
              ))}
            </ul>
          </div>
        </section>

        {/* -------------------------------------------------------- One more thing */}
        <section className="animate-reveal relative overflow-hidden rounded-4xl bg-foreground p-6 text-background shadow-sm sm:p-8">
          <div className="relative space-y-4">
            <div className="flex items-center gap-3">
              <span className="grid size-10 shrink-0 place-items-center rounded-full bg-primary text-primary-foreground">
                <IconFileZip size={20} />
              </span>
              <span className="inline-flex items-center rounded-full border border-background/20 bg-background/10 px-3 py-1 font-heading text-xs font-bold tracking-wider uppercase">
                {l.oneMoreThing.eyebrow}
              </span>
            </div>
            <h2 className="max-w-2xl font-heading text-2xl font-extrabold tracking-tight sm:text-3xl">
              {l.oneMoreThing.title}
            </h2>
            <p className="max-w-2xl text-sm leading-relaxed opacity-85">
              {l.oneMoreThing.body}
            </p>
            <ul className="flex flex-wrap gap-2 pt-1">
              {l.oneMoreThing.highlights.map((item, idx) => (
                <li
                  key={idx}
                  className="inline-flex items-center gap-1.5 rounded-full border border-background/15 bg-background/10 px-3 py-1 text-xs font-medium"
                >
                  <IconCircleCheck size={14} className="shrink-0 opacity-90" />
                  <span>{item}</span>
                </li>
              ))}
            </ul>
            <p className="max-w-2xl text-[11px] leading-relaxed opacity-65">
              {l.oneMoreThing.footnote}
            </p>
          </div>
        </section>

        {/* ----------------------------------------------------------------- FAQ */}
        <section id="faq" className="scroll-mt-20 space-y-3">
          <SectionHeading eyebrow={l.faq.eyebrow} title={l.faq.title} />
          <div className="animate-reveal space-y-2.5">
            {l.faq.items.map((item, idx) => (
              <details
                key={idx}
                className="group rounded-2xl bg-muted p-4 transition-[background-color] duration-(--duration-fast) ease-(--ease-out) hover:bg-secondary-container/50"
              >
                <summary className="flex cursor-pointer list-none items-center justify-between gap-2 [&::-webkit-details-marker]:hidden">
                  <span className="font-heading text-sm font-bold text-foreground">{item.q}</span>
                  <IconChevronDown
                    size={20}
                    className="shrink-0 text-muted-foreground transition-[rotate] duration-(--duration-ui) ease-(--ease-out) group-open:rotate-180 motion-reduce:transition-none"
                  />
                </summary>
                <p className="pt-2 text-xs leading-relaxed text-muted-foreground">{item.a}</p>
              </details>
            ))}
          </div>
        </section>
      </main>

      <footer className="mx-auto w-full max-w-md space-y-4 px-4 pt-2 pb-8 text-muted-foreground sm:max-w-2xl lg:max-w-5xl">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex w-fit items-center gap-2 rounded-full bg-muted px-3.5 py-1.5">
            <span className="size-2.5 rounded-full bg-accent-foreground" />
            <span className="font-heading text-xs font-bold text-foreground">{l.footer.badge}</span>
          </div>
          <LanguageSwitcher />
        </div>
        <nav className="flex flex-wrap gap-x-4 gap-y-2 font-heading text-xs font-semibold">
          <a className="text-foreground hover:underline" href="#pricing">
            {l.footer.rateCard}
          </a>
          <a className="text-foreground hover:underline" href="#privacy">
            {l.footer.privacy}
          </a>
          <a className="text-foreground hover:underline" href="#faq">
            {l.footer.faq}
          </a>
          <a className="text-foreground hover:underline" href="/login">
            {t.common.signIn}
          </a>
        </nav>
        <div className="space-y-1 text-xs leading-relaxed">
          <p>{l.footer.copyright(new Date().getFullYear())}</p>
          <p className="text-muted-foreground/80">{l.footer.trademark}</p>
        </div>
      </footer>
    </div>
  );
}
