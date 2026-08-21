import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/")({
  // Prerendered at build time: static content, no data fetching, no bindings.
  staticData: { prerender: true },
  component: LandingPage,
});

function LandingPage() {
  return (
    <div className="min-h-screen bg-white">
      <header className="border-b border-slate-200">
        <div className="mx-auto flex max-w-3xl items-center justify-between px-4 py-4">
          <span className="text-lg font-semibold text-slate-900">Photo Backup Portal</span>
          <a
            href="/login"
            className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-700"
          >
            Sign in
          </a>
        </div>
      </header>

      <main className="mx-auto max-w-3xl space-y-8 px-4 py-16">
        <section className="space-y-4">
          <h1 className="text-4xl font-semibold tracking-tight text-slate-900">
            Your photos, backed up safely.
          </h1>
          <p className="max-w-xl text-lg text-slate-600">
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
            <div key={card.title} className="rounded-xl border border-slate-200 p-4">
              <h2 className="font-medium text-slate-900">{card.title}</h2>
              <p className="mt-1 text-sm text-slate-600">{card.body}</p>
            </div>
          ))}
        </section>
      </main>

      <footer className="border-t border-slate-200 py-6 text-center text-xs text-slate-400">
        Photo Backup Portal
      </footer>
    </div>
  );
}
