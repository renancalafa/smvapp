/**
 * Route-level fallback so soft-nav into /panela/[sessionId] updates history
 * immediately instead of waiting on the full RSC payload (dynamic, auth + DB).
 */
export default function PanelaLoading() {
  return (
    <section
      className="mx-auto flex w-full max-w-5xl flex-col gap-5"
      aria-busy="true"
      aria-live="polite"
    >
      <div className="flex flex-col gap-3 border-b border-white/10 pb-4 sm:flex-row sm:items-end sm:justify-between">
        <div className="space-y-3">
          <div className="h-4 w-16 animate-pulse rounded bg-white/10 motion-reduce:animate-none" />
          <div className="flex items-center gap-2.5">
            <div className="size-10 animate-pulse rounded-xl bg-smv-gold/15 ring-1 ring-smv-gold/25 motion-reduce:animate-none" />
            <div className="space-y-2">
              <div className="h-7 w-52 animate-pulse rounded bg-white/10 motion-reduce:animate-none" />
              <div className="h-4 w-28 animate-pulse rounded bg-white/10 motion-reduce:animate-none" />
            </div>
          </div>
        </div>
        <div className="h-8 w-24 animate-pulse rounded-full bg-white/10 motion-reduce:animate-none" />
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <div className="h-64 animate-pulse rounded-2xl border border-white/10 bg-smv-navy-card/60 motion-reduce:animate-none" />
        <div className="h-64 animate-pulse rounded-2xl border border-white/10 bg-smv-navy-card/60 motion-reduce:animate-none" />
      </div>
      <p className="sr-only">Carregando panela…</p>
    </section>
  );
}
