export type Locale = "en" | "id";

export const SUPPORTED_LOCALES: readonly Locale[] = ["en", "id"] as const;

export const DEFAULT_LOCALE: Locale = "en";

export const LANG_COOKIE = "gpot_lang";
export const LANG_STORAGE_KEY = "gpot_lang";

export function intlLocaleTag(locale: Locale): string {
  return locale === "id" ? "id-ID" : "en-US";
}
