/**
 * Shared soft-nav fallback for pages under the authenticated app shell.
 * Updates the main content immediately while the destination RSC resolves.
 * Nested routes (e.g. /panela/[sessionId]) may supply a more specific loading.tsx.
 */
export default function AppLoading() {
  return (
    <section className="flex flex-col gap-5" aria-busy="true" aria-live="polite">
      <div className="space-y-3">
        <div className="h-3 w-20 animate-pulse rounded bg-smv-gold/20 motion-reduce:animate-none" />
        <div className="h-8 w-48 max-w-full animate-pulse rounded bg-white/10 motion-reduce:animate-none" />
        <div className="h-4 w-72 max-w-full animate-pulse rounded bg-white/10 motion-reduce:animate-none" />
      </div>
      <div className="h-36 animate-pulse rounded-2xl border border-white/10 bg-smv-navy-card/50 motion-reduce:animate-none" />
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="h-28 animate-pulse rounded-2xl border border-white/10 bg-smv-navy-card/40 motion-reduce:animate-none" />
        <div className="h-28 animate-pulse rounded-2xl border border-white/10 bg-smv-navy-card/40 motion-reduce:animate-none" />
      </div>
      <div className="h-40 animate-pulse rounded-2xl border border-white/10 bg-smv-navy-card/40 motion-reduce:animate-none" />
      <p className="sr-only">Carregando…</p>
    </section>
  );
}
