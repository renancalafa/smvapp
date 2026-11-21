import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { BIRTHDAY_STATUS_LABEL } from "@/domain/birthday/labels";
import {
  darkAlertWarn,
  darkBackLink,
  darkBody,
  darkMuted,
  darkTitle,
} from "@/lib/ui/dark-surfaces";
import { requireViewer } from "@/server/auth/dal";
import { getBirthdayDraftView } from "@/server/modules/birthday/service";
import { isUuid } from "@/server/modules/members/validation";
import { PanelaCakeIcon, PlayerMiniCard, StatusPill, StrengthMeter } from "../panela-ui";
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

  const statusLabel = BIRTHDAY_STATUS_LABEL[draft.status] ?? draft.status;

  return (
    <section className="mx-auto flex w-full max-w-5xl flex-col gap-5">
      <div className="flex flex-col gap-3 border-b border-white/10 pb-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <Link href="/" className={darkBackLink}>
            ‹ Início
          </Link>
          <div className="mt-2 flex items-center gap-2.5">
            <span className="flex size-10 items-center justify-center rounded-xl bg-smv-gold/15 text-smv-gold-bright ring-1 ring-smv-gold/35">
              <PanelaCakeIcon className="size-5" />
            </span>
            <div>
              <h1 className={darkTitle}>Panela de Aniversário</h1>
              <p className={`${darkMuted} mt-0.5`}>
                v{draft.version}
                {draft.selectionWindowOpen ? " · seleção aberta" : " · seleção fechada"}
              </p>
            </div>
          </div>
        </div>
        <StatusPill status={draft.status} label={statusLabel} />
      </div>

      {draft.reviewReason && draft.status !== "FINALIZED" && draft.status !== "CANCELLED" && (
        <p className={darkAlertWarn}>Admin: {draft.reviewReason}</p>
      )}

      {draft.canEditAsCelebrant ? (
        <PanelaPickForm
          sessionId={sessionId}
          version={draft.version}
          requiredPicks={draft.requiredPicks}
          target={draft.target}
          celebrants={draft.celebrants}
          eligible={draft.eligible}
          selectedIds={draft.picks.map((p) => p.memberId)}
          strength={draft.strength}
        />
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
          <div className="rounded-2xl border border-white/10 bg-smv-navy-card/80 p-4 ring-1 ring-white/5">
            <p className="text-xs font-semibold uppercase tracking-[0.14em] text-smv-gold">
              Aniversariantes
            </p>
            <ul className="mt-3 flex flex-col gap-2">
              {draft.celebrants.map((c) => (
                <li key={c.memberId}>
                  <PlayerMiniCard
                    name={c.name}
                    overall={c.overall}
                    footnote={c.confirmed ? "Confirmou" : "Pendente"}
                  />
                </li>
              ))}
            </ul>
            <p className="mt-4 text-xs font-semibold uppercase tracking-[0.14em] text-smv-gold">
              Companheiros
            </p>
            {draft.picks.length === 0 ? (
              <p className={`mt-3 ${darkBody}`}>Ainda sem escolhas salvas.</p>
            ) : (
              <ul className="mt-3 flex flex-col gap-2">
                {draft.picks.map((p) => (
                  <li key={p.memberId}>
                    <PlayerMiniCard name={p.name} overall={p.overall} />
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div className="rounded-2xl border border-white/10 bg-gradient-to-b from-smv-navy-card to-smv-navy-deep p-4 ring-1 ring-white/5">
            <StrengthMeter
              teamSum={draft.strength?.teamSum ?? null}
              target={draft.target}
              overTarget={Boolean(draft.strength?.overTarget)}
              delta={draft.strength?.delta ?? null}
              remaining={Math.max(0, draft.requiredPicks - draft.picks.length)}
              requiredPicks={draft.requiredPicks}
              selectedCount={draft.picks.length}
            />
            {draft.viewerIsCelebrant &&
              !draft.viewerHasConfirmed &&
              draft.picks.length === draft.requiredPicks &&
              (draft.status === "BUILDING" || draft.status === "REJECTED") && (
                <PanelaPickForm
                  sessionId={sessionId}
                  version={draft.version}
                  requiredPicks={draft.requiredPicks}
                  target={draft.target}
                  celebrants={draft.celebrants}
                  eligible={draft.eligible}
                  selectedIds={draft.picks.map((p) => p.memberId)}
                  strength={draft.strength}
                  confirmOnly
                />
              )}
            {!draft.selectionWindowOpen &&
              draft.viewerIsCelebrant &&
              (draft.status === "BUILDING" || draft.status === "REJECTED") && (
                <p className={`mt-3 ${darkMuted}`}>
                  Aguarde o admin abrir a janela de seleção.
                </p>
              )}
            {draft.status === "SUBMITTED" && (
              <p className={`mt-3 ${darkMuted}`}>Enviada — aguardando aprovação do admin.</p>
            )}
            {draft.status === "FINALIZED" && (
              <p className={`mt-3 ${darkMuted}`}>Aprovada — time fixo no sorteio.</p>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
