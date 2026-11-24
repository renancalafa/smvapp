import type { Metadata } from "next";
import { requireViewer } from "@/server/auth/dal";
import { isUuid } from "@/server/modules/members/validation";
import { getMuralPageData, type MuralSort } from "@/server/modules/mural/queries";
import { darkCard, darkEmpty, darkSectionLabel, darkTitle } from "@/lib/ui/dark-surfaces";
import { shellSubtext } from "@/lib/ui/shell-text";
import { formatDateTime, formatSessionTitle } from "@/app/(app)/sessions/format";
import { MuralClient } from "./mural-client";

export const metadata: Metadata = { title: "Mural das Lamentações" };
export const dynamic = "force-dynamic";

function parseSort(raw: string | string[] | undefined): MuralSort {
  const value = Array.isArray(raw) ? raw[0] : raw;
  return value === "liked" ? "liked" : "newest";
}

export default async function MuralPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const viewer = await requireViewer();
  const params = await searchParams;
  const rawSession = Array.isArray(params.sessionId) ? params.sessionId[0] : params.sessionId;
  const sessionId = rawSession && isUuid(rawSession) ? rawSession : null;
  const sort = parseSort(params.sort);
  const data = await getMuralPageData(viewer, { sessionId, sort });
  const timeZone = viewer.group.timezone;

  return (
    <section className="flex flex-col gap-4 text-smv-cream sm:gap-5">
      <header className={`${darkCard} px-4 py-3 sm:px-5`}>
        <p className={darkSectionLabel}>Social da pelada</p>
        <h1 className={`${darkTitle} mt-0.5 text-xl leading-tight sm:text-2xl`}>Mural das Lamentações</h1>
        <p className={`${shellSubtext} mt-1`}>O jogo acaba. A resenha continua.</p>
      </header>

      {data.sessions.length === 0 || !data.selected ? (
        <div className={`${darkEmpty} py-10`}>
          <p className="font-medium text-smv-cream">Nenhum mural disponível</p>
          <p className="mt-2 text-sm text-white/55">
            O mural abre automaticamente quando um administrador encerra a sessão.
          </p>
        </div>
      ) : (
        <MuralClient
          sessions={data.sessions.map((session) => ({
            id: session.id,
            label: formatSessionTitle(session.startsAt, timeZone),
          }))}
          selectedSessionId={data.selected.id}
          sort={data.sort}
          postingOpen={data.postingOpen}
          deadlineLabel={formatDateTime(data.selected.muralClosesAt, timeZone)}
          canPublish={data.canPublish}
          presentPeers={data.presentPeers}
          posts={data.posts.map((post) => ({
            ...post,
            createdAtIso: post.createdAt.toISOString(),
            updatedAtIso: post.updatedAt.toISOString(),
            createdAtLabel: formatDateTime(post.createdAt, timeZone),
          }))}
        />
      )}
    </section>
  );
}
