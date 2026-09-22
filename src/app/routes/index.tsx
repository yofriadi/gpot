import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/")({
  // Prerendered at build time: static content, no data fetching, no bindings.
  staticData: { prerender: true },
  component: LandingPage,
});

function LandingPage() {
  return (
    // `viewport-fit=cover` is a document-level meta (see `routes/__root.tsx`),
    // so it applies here too — and this page manages no insets of its own.
    // Without the padding the footer sits under the home indicator. Resolves to
    // 0 where `env()` is 0, so desktop is unchanged.
    //
    // BOTTOM ONLY, and that is a known limit: in landscape the notch produces
    // `safe-area-inset-left`/`-right` (44–59px), not bottom, and nothing in this
    // app consumes those — so the header's `px-4` sits inside the notch inset on
    // a phone held sideways. Accepted residual, recorded in design D7; the album
    // portal is the only in-scope surface and it is portrait-first.
    <div className="min-h-screen bg-background pb-[env(safe-area-inset-bottom)]">
      <header className="border-b border-border">
        <div className="mx-auto flex max-w-3xl items-center justify-between px-4 py-4">
          <span className="text-lg font-semibold text-foreground">Photo Backup Portal</span>
          <a
            href="/login"
            // A button-styled anchor, so it declares a `data-slot` and the base
            // layer treats it as a control (no text selection, no iOS long-press
            // callout). Without the attribute the `a[data-slot]` rule skips it
            // and it stays selectable — see the note above that rule.
            data-slot="sign-in-link"
            className="rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground hover:bg-primary/80"
          >
            Sign in
          </a>
        </div>
      </header>

      <main className="mx-auto max-w-3xl space-y-8 px-4 py-16">
        <section className="space-y-4">
          <h1 className="text-4xl font-semibold tracking-tight text-foreground">
            Your photos, backed up safely.
          </h1>
          <p className="max-w-xl text-lg text-foreground/70">
            A small, personal service: you share a photo or video folder with us, we back it up to a
            dedicated Google Photos library, and you get a private link to the result. No apps, no
            accounts to manage — just your memories, kept safe.
          </p>
        </section>

        <section className="grid gap-4 sm:grid-cols-3">
          {[
            { title: "1. Share", body: "Send us the folder or album you want backed up." },
            {
              title: "2. We copy",
              body: "Everything is copied into a private, backed-up library.",
            },
            { title: "3. You get a link", body: "View and download your photos any time." },
          ].map((card) => (
            <div key={card.title} className="rounded-xl border border-border p-4">
              <h2 className="font-medium text-foreground">{card.title}</h2>
              <p className="mt-1 text-sm text-foreground/70">{card.body}</p>
            </div>
          ))}
        </section>
      </main>

      <footer className="border-t border-border py-6 text-center text-xs text-muted-foreground/70">
        Photo Backup Portal
      </footer>
    </div>
  );
}
