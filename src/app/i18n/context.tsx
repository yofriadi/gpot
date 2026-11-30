import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { detectClientLocale, persistLocale } from "./detect";
import { en, type Messages } from "./en";
import { id } from "./id";
import { DEFAULT_LOCALE, intlLocaleTag, type Locale } from "./types";

const DICTIONARIES: Record<Locale, Messages> = { en, id };

export function getMessages(locale: Locale): Messages {
  return DICTIONARIES[locale] ?? en;
}

export interface I18nContextValue {
  locale: Locale;
  localeTag: string;
  setLocale: (next: Locale) => void;
  t: Messages;
}

const DEFAULT_VALUE: I18nContextValue = {
  locale: DEFAULT_LOCALE,
  localeTag: intlLocaleTag(DEFAULT_LOCALE),
  setLocale: () => {},
  t: en,
};

const I18nContext = createContext<I18nContextValue>(DEFAULT_VALUE);

/**
 * Provides the active locale and typed translation dictionary (`t`).
 *
 * Hydration safety: `initialLocale` comes from SSR/prerender context (always
 * `"en"` on prerendered routes, or request-detected on SSR routes). When
 * `detectOnMount` is true (e.g. prerendered `/` where the build had no browser
 * headers), the client syncs once on mount to `localStorage` / cookie /
 * `navigator.language` inside `useEffect`, avoiding React hydration mismatches
 * and ensuring subsequent client-side navigations never overwrite a manual
 * locale selection.
 */
export function I18nProvider({
  initialLocale = DEFAULT_LOCALE,
  detectOnMount = true,
  children,
}: {
  initialLocale?: Locale;
  detectOnMount?: boolean;
  children: ReactNode;
}) {
  const [locale, setLocaleState] = useState<Locale>(initialLocale);
  const didDetectOnMount = useRef(false);

  useEffect(() => {
    if (didDetectOnMount.current) return;
    didDetectOnMount.current = true;
    if (!detectOnMount) {
      document.documentElement.lang = initialLocale;
      return;
    }
    const clientLocale = detectClientLocale();
    if (clientLocale !== initialLocale) {
      setLocaleState(clientLocale);
    }
    document.documentElement.lang = clientLocale;
  }, [detectOnMount, initialLocale]);

  useEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);

  const setLocale = useCallback((next: Locale) => {
    setLocaleState(next);
    persistLocale(next);
  }, []);

  const value = useMemo<I18nContextValue>(
    () => ({
      locale,
      localeTag: intlLocaleTag(locale),
      setLocale,
      t: getMessages(locale),
    }),
    [locale, setLocale],
  );

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18nContextValue {
  return useContext(I18nContext);
}
