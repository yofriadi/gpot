import { createFileRoute } from "@tanstack/react-router";

import { DEFAULT_LOCALE, getMessages, type Locale } from "../i18n";
import { LEGAL_DOCS } from "../legal/content";
import { LegalPage } from "../pages/LegalPage";

export const Route = createFileRoute("/terms-of-service")({
  head: ({ match }) => {
    const lang: Locale = match.context.lang ?? DEFAULT_LOCALE;
    const doc = LEGAL_DOCS[lang].terms;
    return {
      meta: [
        { title: `${doc.title} — ${getMessages(lang).meta.appTitle}` },
        { name: "description", content: doc.subtitle },
      ],
    };
  },
  component: TermsRoute,
});

function TermsRoute() {
  return <LegalPage slug="terms" />;
}
