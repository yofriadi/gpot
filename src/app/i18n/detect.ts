import { DEFAULT_LOCALE, LANG_COOKIE, LANG_STORAGE_KEY, type Locale } from "./types";

/**
 * Normalizes a BCP-47 / legacy language tag (`id`, `id-ID`, `in`, `en-US`, …)
 * into a supported `Locale`, or returns `null` if unrecognized.
 */
export function normalizeLocale(raw: string | null | undefined): Locale | null {
  if (!raw) return null;
  const base = raw.trim().toLowerCase().split(/[-_]/)[0];
  if (base === "id" || base === "in") return "id";
  if (base === "en") return "en";
  return null;
}

/** Reads `gpot_lang` from a raw Cookie header string. */
export function detectLocaleFromCookie(cookieHeader: string | null | undefined): Locale | null {
  if (!cookieHeader) return null;
  const parts = cookieHeader.split(";");
  for (const part of parts) {
    const trimmed = part.trim();
    if (trimmed.startsWith(`${LANG_COOKIE}=`)) {
      let raw = trimmed.slice(LANG_COOKIE.length + 1).trim();
      if (raw.startsWith('"') && raw.endsWith('"') && raw.length >= 2) {
        raw = raw.slice(1, -1);
      }
      try {
        raw = decodeURIComponent(raw);
      } catch {
        // Keep raw value if malformed percent-encoding.
      }
      return normalizeLocale(raw);
    }
  }
  return null;
}

/**
 * Parses `Accept-Language` quality preferences (`id-ID,id;q=0.9,en-US;q=0.8`)
 * and returns the highest-priority supported locale, falling back to English.
 */
export function detectLocaleFromAcceptLanguage(header: string | null | undefined): Locale {
  if (!header) return DEFAULT_LOCALE;
  const ranked = header
    .split(",")
    .map((entry, index) => {
      const [rawTag, ...params] = entry.trim().split(";");
      let q = 1;
      for (const param of params) {
        const [k, v] = param.trim().split("=");
        if (k === "q" && v !== undefined && v.trim() !== "") {
          const parsed = Number(v.trim());
          if (Number.isFinite(parsed) && parsed >= 0 && parsed <= 1) {
            q = parsed;
          }
        }
      }
      return { locale: normalizeLocale(rawTag), q, index };
    })
    .filter((item): item is { locale: Locale; q: number; index: number } =>
      item.locale !== null && item.q > 0,
    )
    .sort((a, b) => (b.q !== a.q ? b.q - a.q : a.index - b.index));

  return ranked[0]?.locale ?? DEFAULT_LOCALE;
}

/** Server-side detection: cookie preference takes precedence over Accept-Language. */
export function detectRequestLocale(request: Request): Locale {
  const fromCookie = detectLocaleFromCookie(request.headers.get("cookie"));
  if (fromCookie) return fromCookie;
  return detectLocaleFromAcceptLanguage(request.headers.get("accept-language"));
}

/**
 * Client-side detection: `localStorage` → `document.cookie` → `navigator.languages`
 * → `navigator.language`, falling back to English.
 */
export function detectClientLocale(): Locale {
  if (typeof window === "undefined") return DEFAULT_LOCALE;

  try {
    const stored = normalizeLocale(window.localStorage.getItem(LANG_STORAGE_KEY));
    if (stored) return stored;
  } catch {
    // Private browsing or blocked storage — continue to cookie/navigator.
  }

  if (typeof document !== "undefined") {
    const fromCookie = detectLocaleFromCookie(document.cookie);
    if (fromCookie) return fromCookie;
  }

  if (typeof navigator !== "undefined") {
    const candidates = navigator.languages?.length ? navigator.languages : [navigator.language];
    for (const candidate of candidates) {
      const normalized = normalizeLocale(candidate);
      if (normalized) return normalized;
    }
  }

  return DEFAULT_LOCALE;
}

/** Persists a manual language selection for both client hydration and SSR requests. */
export function persistLocale(locale: Locale): void {
  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem(LANG_STORAGE_KEY, locale);
    } catch {
      // Ignore storage failures.
    }
  }
  if (typeof document !== "undefined") {
    const secure =
      typeof window !== "undefined" && window.location?.protocol === "https:" ? "; Secure" : "";
    document.cookie = `${LANG_COOKIE}=${locale}; path=/; max-age=31536000; SameSite=Lax${secure}`;
    document.documentElement.lang = locale;
  }
}
