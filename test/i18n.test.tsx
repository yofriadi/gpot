import { afterEach, describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import {
  I18nProvider,
  LANG_COOKIE,
  LANG_STORAGE_KEY,
  detectClientLocale,
  detectLocaleFromAcceptLanguage,
  detectLocaleFromCookie,
  detectRequestLocale,
  getMessages,
  intlLocaleTag,
  normalizeLocale,
} from "../src/app/i18n";
import { LoginPage, loginAlertMessage } from "../src/app/pages/LoginPage";
import { LanguageSwitcher } from "../src/app/components/LanguageSwitcher";
import { AlbumListEmptyState } from "../src/app/components/AlbumListEmptyState";
import { fullDateLabel, monthYearLabel } from "../src/app/components/ui/sticky-month-header";

describe("normalizeLocale", () => {
  it("normalizes Indonesian and English language tags", () => {
    expect(normalizeLocale("id")).toBe("id");
    expect(normalizeLocale("id-ID")).toBe("id");
    expect(normalizeLocale("in")).toBe("id");
    expect(normalizeLocale("in_ID")).toBe("id");
    expect(normalizeLocale("en")).toBe("en");
    expect(normalizeLocale("en-US")).toBe("en");
    expect(normalizeLocale("EN-GB")).toBe("en");
  });

  it("returns null for unsupported or empty tags", () => {
    expect(normalizeLocale("")).toBeNull();
    expect(normalizeLocale(null)).toBeNull();
    expect(normalizeLocale(undefined)).toBeNull();
    expect(normalizeLocale("fr-FR")).toBeNull();
    expect(normalizeLocale("ja")).toBeNull();
  });
});

describe("detectLocaleFromAcceptLanguage", () => {
  it("selects the highest-priority supported locale and falls back to en", () => {
    expect(detectLocaleFromAcceptLanguage("id-ID,id;q=0.9,en-US;q=0.8")).toBe("id");
    expect(detectLocaleFromAcceptLanguage("en-US,en;q=0.9,id;q=0.8")).toBe("en");
    expect(detectLocaleFromAcceptLanguage("fr-FR,id;q=0.5")).toBe("id");
    expect(detectLocaleFromAcceptLanguage("en;q=0.5,id;q=0.9")).toBe("id");
    expect(detectLocaleFromAcceptLanguage("in-ID,en;q=0.7")).toBe("id");
    expect(detectLocaleFromAcceptLanguage("ja,ko;q=0.9")).toBe("en");
    expect(detectLocaleFromAcceptLanguage(null)).toBe("en");
  });

  it("respects q=0 exclusions, tie-breaking order, and ignores malformed q params", () => {
    expect(detectLocaleFromAcceptLanguage("id;q=0, en;q=0.5")).toBe("en");
    expect(detectLocaleFromAcceptLanguage("id;q=0.8, en;q=0.8")).toBe("id");
    expect(detectLocaleFromAcceptLanguage("en;q=0.8, id;q=0.8")).toBe("en");
    expect(detectLocaleFromAcceptLanguage("id;q=, en;q=0.5")).toBe("id");
    expect(detectLocaleFromAcceptLanguage("id;q=2, en;q=0.9")).toBe("id");
  });
});

describe("detectLocaleFromCookie and detectRequestLocale", () => {
  it("reads gpot_lang from Cookie headers including quoted and encoded values", () => {
    expect(detectLocaleFromCookie("other=1; gpot_lang=id; foo=bar")).toBe("id");
    expect(detectLocaleFromCookie("gpot_lang=en")).toBe("en");
    expect(detectLocaleFromCookie('gpot_lang="id"')).toBe("id");
    expect(detectLocaleFromCookie("gpot_lang=id%2DID")).toBe("id");
    expect(detectLocaleFromCookie("gpot_lang=fr")).toBeNull();
    expect(detectLocaleFromCookie(null)).toBeNull();
  });

  it("prefers cookie over Accept-Language on incoming requests", () => {
    const reqCookieEn = new Request("https://example.com/", {
      headers: { cookie: "gpot_lang=en", "accept-language": "id-ID,id;q=0.9" },
    });
    expect(detectRequestLocale(reqCookieEn)).toBe("en");

    const reqHeaderId = new Request("https://example.com/", {
      headers: { "accept-language": "id-ID,id;q=0.9,en;q=0.8" },
    });
    expect(detectRequestLocale(reqHeaderId)).toBe("id");

    const reqFallback = new Request("https://example.com/");
    expect(detectRequestLocale(reqFallback)).toBe("en");
  });
});

describe("detectClientLocale", () => {
  const originalWindow = globalThis.window;
  const originalDocument = globalThis.document;
  const originalNavigator = globalThis.navigator;

  afterEach(() => {
    Object.defineProperty(globalThis, "window", {
      value: originalWindow,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(globalThis, "document", {
      value: originalDocument,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(globalThis, "navigator", {
      value: originalNavigator,
      configurable: true,
      writable: true,
    });
  });

  function stubBrowser({
    storage,
    cookie = "",
    languages = [],
    language = "",
  }: {
    storage?: string | null;
    cookie?: string;
    languages?: string[];
    language?: string;
  }) {
    Object.defineProperty(globalThis, "window", {
      value: {
        localStorage: {
          getItem: (k: string) => (k === LANG_STORAGE_KEY ? (storage ?? null) : null),
        },
      },
      configurable: true,
      writable: true,
    });
    Object.defineProperty(globalThis, "document", {
      value: { cookie },
      configurable: true,
      writable: true,
    });
    Object.defineProperty(globalThis, "navigator", {
      value: { languages, language },
      configurable: true,
      writable: true,
    });
  }

  it("follows localStorage → cookie → navigator.languages → navigator.language → en", () => {
    stubBrowser({ storage: "id", cookie: `${LANG_COOKIE}=en`, languages: ["en-US"] });
    expect(detectClientLocale()).toBe("id");

    stubBrowser({ storage: null, cookie: `${LANG_COOKIE}=id`, languages: ["en-US"] });
    expect(detectClientLocale()).toBe("id");

    stubBrowser({ storage: null, cookie: "", languages: ["fr-FR", "id-ID", "en-US"] });
    expect(detectClientLocale()).toBe("id");

    stubBrowser({ storage: null, cookie: "", languages: [], language: "in-ID" });
    expect(detectClientLocale()).toBe("id");

    stubBrowser({ storage: null, cookie: "", languages: ["ja-JP"], language: "ja-JP" });
    expect(detectClientLocale()).toBe("en");
  });
});

describe("English and Indonesian dictionaries", () => {
  it("keeps exact key parity and non-empty strings across every section", () => {
    function assertParityAndNonEmpty(enNode: unknown, idNode: unknown, path: string) {
      expect(typeof idNode, path).toBe(typeof enNode);
      if (typeof enNode === "string") {
        expect(enNode.trim().length, `en.${path}`).toBeGreaterThan(0);
        expect((idNode as string).trim().length, `id.${path}`).toBeGreaterThan(0);
      } else if (Array.isArray(enNode)) {
        expect(Array.isArray(idNode), path).toBe(true);
        const idArr = idNode as unknown[];
        expect(idArr.length, path).toBe(enNode.length);
        enNode.forEach((item, i) => assertParityAndNonEmpty(item, idArr[i], `${path}[${i}]`));
      } else if (enNode && typeof enNode === "object") {
        const enKeys = Object.keys(enNode).sort();
        const idKeys = Object.keys(idNode as Record<string, unknown>).sort();
        expect(idKeys, path).toEqual(enKeys);
        for (const key of enKeys) {
          assertParityAndNonEmpty(
            (enNode as Record<string, unknown>)[key],
            (idNode as Record<string, unknown>)[key],
            path ? `${path}.${key}` : key,
          );
        }
      }
    }
    assertParityAndNonEmpty(getMessages("en"), getMessages("id"), "");
  });

  it("formats pluralization and parameterized strings cleanly in both locales", () => {
    const en = getMessages("en");
    const id = getMessages("id");

    expect(en.common.photosCount(1)).toBe("1 photo");
    expect(en.common.photosCount(3)).toBe("3 photos");
    expect(id.common.photosCount(1)).toBe("1 foto");
    expect(id.common.photosCount(3)).toBe("3 foto");

    expect(en.common.videosCount(1)).toBe("1 video");
    expect(en.common.videosCount(2)).toBe("2 videos");
    expect(id.common.videosCount(2)).toBe("2 video");

    expect(en.common.entriesCount(1)).toBe("1 entry");
    expect(en.common.entriesCount(4)).toBe("4 entries");
    expect(id.common.entriesCount(4)).toBe("4 entri");

    for (const dict of [en, id]) {
      expect(dict.landing.pricing.flatRate.shootExample("Rp 50.000", "Rp 150.000")).toContain(
        "Rp 150.000",
      );
      expect(dict.landing.pricing.flatRate.highlightsWithMin("Rp 10.000")).toHaveLength(3);
      expect(dict.landing.pricing.flatRate.highlightsWithMin("Rp 10.000")[0]).toContain(
        "Rp 10.000",
      );
      expect(dict.landing.pricing.flatRate.highlightsNoMin).toHaveLength(3);
      expect(dict.landing.pricing.gpotCard.price("Rp 10.000")).toContain("Rp 10.000");
      for (const key of ["offSeason", "retention", "video", "quota"] as const) {
        expect(dict.landing.pricing.rowLabels[key].trim().length).toBeGreaterThan(0);
        expect(dict.landing.pricing.gpotCard.values[key].trim().length).toBeGreaterThan(0);
        expect(dict.landing.pricing.monthlyCard.values[key].trim().length).toBeGreaterThan(0);
      }
      expect(dict.landing.footer.copyright(2026)).toContain("2026");
      expect(dict.portal.detail.storageChargeLine("0.5 GB", "Rp 5.000")).toContain("0.5 GB");
      expect(dict.portal.detail.storageChargeLine("0.5 GB", "Rp 5.000")).toContain("Rp 5.000");
      expect(dict.portal.detail.breakdown.avgSizePerFile("15 MB")).toContain("15 MB");
      expect(dict.portal.detail.breakdown.excludedFilesNote(3)).toContain("3");
      expect(dict.portal.detail.belowMinOrderNote("Rp 10.000")).toContain("Rp 10.000");
      expect(dict.admin.users.editTitle("a@b.com")).toContain("a@b.com");
      expect(dict.admin.links.editDialogTitle("Shoot")).toContain("Shoot");
      expect(dict.admin.links.ownedByImmutable("Ada", "ada@x.io")).toContain("ada@x.io");
      expect(dict.admin.billing.meteredStats(10, 2, 1, 3, "2026-01-01")).toContain("10");
      expect(dict.admin.billing.breakevenMonths(4)).toContain("4");
      expect(dict.admin.billing.holdingDetail(1, "tomorrow")).toContain("1");
      expect(dict.admin.billing.toggleReview(true, 2)).toContain("2");
      expect(dict.admin.billing.toggleReview(false, 1)).toContain("1");
      expect(dict.admin.billing.rateCard.nonNegativeIntError("Field")).toContain("Field");
      expect(dict.admin.billing.rateCard.landingSync.inSync(5)).toContain("5");
      expect(
        dict.admin.billing.rateCard.landingSync.diffLine("Photos", "Rp 3.000", "Rp 2.500"),
      ).toContain("Rp 2.500");
      expect(dict.admin.links.brokenReportsHeading(2)).toContain("2");
      expect(dict.admin.links.replaceShareTitle("Shoot")).toContain("Shoot");
      expect(dict.portal.detail.brokenLink.triggerButton.length).toBeGreaterThan(0);
      expect(dict.portal.submit.fileNotice).toContain(".jpg");
      expect(dict.portal.submit.fileNotice).toContain(".DS_Store");
      expect(dict.landing.oneMoreThing.highlights).toHaveLength(4);
      expect(dict.landing.faq.items[1].a).toContain(".jpg");
      expect(dict.landing.faq.items[1].a).toContain(".DS_Store");
      expect(dict.landing.faq.comparisonItem.a("Rp 50.000")).toContain("Rp 50.000");
    }
  });
});

describe("Localized date formatting", () => {
  it("formats month headers and full dates in Indonesian and English", () => {
    const stamp = "2026-08-17 12:00:00";
    expect(monthYearLabel(stamp, intlLocaleTag("id"))).toBe("Agustus 2026");
    expect(monthYearLabel(stamp, intlLocaleTag("en"))).toBe("August 2026");
    expect(fullDateLabel(stamp, intlLocaleTag("id"))).toBe("17 Agustus 2026");
    expect(fullDateLabel(stamp, intlLocaleTag("en"))).toBe("August 17, 2026");
  });
});

describe("Localized SSR markup", () => {
  it("renders LoginPage and LanguageSwitcher in Bahasa Indonesia when initialLocale=id", () => {
    const html = renderToStaticMarkup(
      <I18nProvider initialLocale="id" detectOnMount={false}>
        <LoginPage error="access_denied" />
      </I18nProvider>,
    );
    expect(html).toContain("Portal Pencadangan Foto");
    expect(html).toContain("Lanjutkan dengan Google");
    expect(html).toContain(loginAlertMessage("access_denied", "id"));
    expect(html).not.toContain("<form");
    expect(html).not.toContain("<input");
  });

  it("renders AlbumListEmptyState in Bahasa Indonesia when initialLocale=id", () => {
    const html = renderToStaticMarkup(
      <I18nProvider initialLocale="id" detectOnMount={false}>
        <AlbumListEmptyState />
      </I18nProvider>,
    );
    expect(html).toContain("Belum ada album. Cadangkan folder pertama Anda untuk memulai.");
  });

  it("marks the active locale button with aria-pressed", () => {
    const htmlId = renderToStaticMarkup(
      <I18nProvider initialLocale="id" detectOnMount={false}>
        <LanguageSwitcher />
      </I18nProvider>,
    );
    expect(htmlId).toContain('aria-label="Ganti ke Bahasa Indonesia" aria-pressed="true"');
    expect(htmlId).toContain('aria-label="Ganti ke Bahasa Inggris" aria-pressed="false"');

    const htmlEn = renderToStaticMarkup(
      <I18nProvider initialLocale="en" detectOnMount={false}>
        <LanguageSwitcher />
      </I18nProvider>,
    );
    expect(htmlEn).toContain('aria-label="Switch to English" aria-pressed="true"');
    expect(htmlEn).toContain('aria-label="Switch to Bahasa Indonesia" aria-pressed="false"');
  });
});
