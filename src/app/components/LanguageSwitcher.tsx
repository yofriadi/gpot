import { useI18n, type Locale } from "../i18n";
import { cn } from "@/lib/utils";

const OPTIONS: readonly { code: Locale; shortLabel: string }[] = [
  { code: "id", shortLabel: "ID" },
  { code: "en", shortLabel: "EN" },
];

/**
 * Compact segmented language toggle (`ID | EN`).
 *
 * Uses plain `<button type="button">` controls (no `<form>` or `<input>`), so it
 * can sit on `/login` without affecting the single-action OAuth card contract.
 */
export function LanguageSwitcher({ className }: { className?: string }) {
  const { locale, setLocale, t } = useI18n();

  return (
    <div
      role="group"
      aria-label={t.common.languageLabel}
      className={cn(
        "inline-flex items-center rounded-full border border-border/70 bg-muted/70 p-0.5 text-xs font-semibold",
        className,
      )}
    >
      {OPTIONS.map(({ code, shortLabel }) => {
        const active = locale === code;
        const label =
          code === "en" ? t.common.switchToEnglish : t.common.switchToIndonesian;
        return (
          <button
            key={code}
            type="button"
            aria-label={label}
            aria-pressed={active}
            onClick={() => setLocale(code)}
            className={cn(
              "min-h-7 min-w-8 cursor-pointer rounded-full px-2.5 py-1 font-heading text-xs font-bold transition-[background-color,color,box-shadow] duration-(--duration-press) ease-(--ease-out)",
              active
                ? "bg-card text-foreground shadow-xs"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            {shortLabel}
          </button>
        );
      })}
    </div>
  );
}
