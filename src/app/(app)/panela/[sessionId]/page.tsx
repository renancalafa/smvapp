import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { BIRTHDAY_STATUS_LABEL } from "@/domain/birthday/labels";
import { formatOverallTarget } from "@/domain/birthday/target";
import { requireViewer } from "@/server/auth/dal";
import { getBirthdayDraftView } from "@/server/modules/birthday/service";
import { isUuid } from "@/server/modules/members/validation";
import { PanelaPickForm } from "./panela-pick-form";

export const metadata: Metadata = { title: "Panela de Aniversário" };

export default async function PanelaPlayerPage({
  params,
}: {
  params: Promise<{ sessionId: string }>;
}) {
  const viewer = await requireViewer();
  const { sessionId } = await params;
  if (!isUuid(sessionId)) notFound();

  const draft = await getBirthdayDraftView(viewer.group.id, sessionId, viewer.member.id);
  if (!draft) notFound();
  if (!draft.viewerIsCelebrant && viewer.member.role !== "ADMIN") notFound();

  return (
    <section className="mx-auto flex w-full max-w-lg flex-col gap-4 px-4 py-6">
      <div>
        <Link href="/" className="text-sm text-zinc-400">
          ‹ Início
        </Link>
        <h1 className="text-xl font-semibold text-white">Panela de Aniversário</h1>
        <p className="text-sm text-zinc-400">
          {BIRTHDAY_STATUS_LABEL[draft.status] ?? draft.status} · v{draft.version}
          {draft.selectionWindowOpen ? " · seleção aberta" : " · seleção fechada"}
        </p>
      </div>

      {draft.reviewReason && draft.status !== "FINALIZED" && draft.status !== "CANCELLED" && (
        <p className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm text-amber-100">
          Admin: {draft.reviewReason}
        </p>
      )}

      <div className="rounded-xl border border-white/10 bg-zinc-900/50 p-4 text-sm text-zinc-200">
        <p className="text-zinc-400">Aniversariantes (fixos)</p>
        <ul className="mt-1">
          {draft.celebrants.map((c) => (
            <li key={c.memberId}>
              {c.name} <span className="text-amber-300">{"★".repeat(c.overall)}</span>
              {c.confirmed ? " · ok" : ""}
            </li>
          ))}
        </ul>
        {draft.strength && (
          <p className="mt-3">
            Soma Overall: <strong>{draft.strength.teamSum}</strong> · alvo{" "}
            <strong>{formatOverallTarget(draft.strength.target)}</strong>
            {draft.strength.overTarget && (
              <span className="block text-amber-300">
                Acima do alvo (+{draft.strength.delta.toFixed(2)}) — aviso apenas.
              </span>
            )}
          </p>
        )}
      </div>

      {draft.canEditAsCelebrant ? (
        <PanelaPickForm
          sessionId={sessionId}
          version={draft.version}
          requiredPicks={draft.requiredPicks}
          eligible={draft.eligible}
          selectedIds={draft.picks.map((p) => p.memberId)}
          strength={draft.strength}
        />
      ) : (
        <div className="rounded-xl border border-white/10 p-4 text-sm text-zinc-300">
          <p className="text-zinc-400">Companheiros escolhidos</p>
          <ul>
            {draft.picks.map((p) => (
              <li key={p.memberId}>
                {p.name} {"★".repeat(p.overall)}
              </li>
            ))}
          </ul>
          {draft.viewerIsCelebrant &&
            !draft.celebrants.find((c) => c.memberId === viewer.member.id)?.confirmed &&
            draft.picks.length === draft.requiredPicks &&
            (draft.status === "BUILDING" || draft.status === "REJECTED") && (
              <PanelaPickForm
                sessionId={sessionId}
                version={draft.version}
                requiredPicks={draft.requiredPicks}
                eligible={draft.eligible}
                selectedIds={draft.picks.map((p) => p.memberId)}
                strength={draft.strength}
                confirmOnly
              />
            )}
          {!draft.selectionWindowOpen && draft.viewerIsCelebrant && (
            <p className="mt-2 text-zinc-500">Aguarde o admin abrir a janela de seleção.</p>
          )}
        </div>
      )}
    </section>
  );
}
