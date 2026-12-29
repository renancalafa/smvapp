import type { Metadata } from "next";
import { isActiveDecidedDraw } from "@/domain/nav/night-mode";
import Link from "next/link";
import { notFound } from "next/navigation";
import { EARLY_DRAW_REQUIREMENT, earlyDrawAllowed, planDraw } from "@/domain/draw/balance";
import { assessRatingCompleteness } from "@/domain/draw/rating-completeness";
import { balancingStrategyLabel } from "@/domain/draw/balance-v3-labels";
import {
  darkAlertWarn,
  darkBody,
  darkCardPad,
  darkMuted,
  darkTitle,
} from "@/lib/ui/dark-surfaces";
import {
  shellBackLink,
  shellMuted,
  shellMutedXs,
  shellSectionLabel,
  shellSubtext,
  shellTitleMd,
} from "@/lib/ui/shell-text";
import { requireAdmin } from "@/server/auth/dal";
import { getActiveDraw, getDrawHistory, getFormation, type DrawView } from "@/server/modules/draws/queries";
import { isUuid } from "@/server/modules/members/validation";
import { allocationPhase, effectiveCapacity } from "@/server/modules/sessions/engine";
import { getSessionBoard } from "@/server/modules/sessions/queries";
import { syncSessionsForRead } from "@/server/modules/sessions/sync";
import { drawStatusText } from "../../../../sessions/draw/draw-section";
import { OverlapWarning } from "./overlap-warning";
import { DraftEditor } from "./draft-editor";
import { OptionCard } from "../../../../sessions/draw/option-card";
import { extraordinaryLabel, formatDateTime, formatSessionTitle } from "../../../../sessions/format";
import { OperateMatchesLink } from "../operate-matches-link";
import {
  CloseVotingForm,
  GenerateDrawForm,
  InvalidateDrawForm,
  OverflowModeForm,
  ResolveTieForm,
  RotatorToggle,
  type AdvancedDrawUi,
} from "./draw-admin-forms";

export const metadata: Metadata = { title: "Sorteio" };

export default async function AdminDrawPage({ params }: { params: Promise<{ sessionId: string }> }) {
  const viewer = await requireAdmin();
  const { sessionId } = await params;
  if (!isUuid(sessionId)) notFound();
  await syncSessionsForRead(viewer.group.id);
  const board = await getSessionBoard(viewer.group.id, sessionId);
  if (!board) notFound();

  const [draw, history, formation] = await Promise.all([
    getActiveDraw(sessionId, viewer.member.id, true),
    getDrawHistory(sessionId, viewer.member.id),
    getFormation(sessionId),
  ]);
  const timeZone = viewer.group.timezone;
  const live = board.phase !== "CANCELLED" && board.phase !== "CLOSED";
  const canCommand = live && !formation.hasMatches;
  const canOperateMatches =
    board.session.status !== "FINISHED" &&
    board.session.status !== "CANCELLED" &&
    isActiveDecidedDraw(draw && {
      status: draw.status,
      winningOptionId: draw.winningOptionId,
      invalidatedAtMs: draw.invalidatedAt?.getTime() ?? null,
    });

  const participants = formation.participants.length;
  const three = formation.teamSize * 3;
  const four = formation.teamSize * 4;
  const overflowRange = participants > three && participants < four;
  const plan = planDraw({ participants, teamSize: formation.teamSize, overflowMode: formation.overflowMode,
    officialIncompleteTeam: formation.officialIncompleteTeam });
  const beforeDeadline = allocationPhase(formation, new Date()) === "PRIORITY";
  const earlyAllowed = beforeDeadline && earlyDrawAllowed({ participants, capacity: effectiveCapacity(formation) });
  const rotatorsMarked = formation.participants.filter((participant) => participant.isRotating).length;
  const showRotators = formation.overflowMode === "FLEXIBLE_ROTATION" && plan.ok && plan.rotatorsRequired > 0;

  const allocatedForRatings = formation.participants.filter((participant) => !showRotators || !participant.isRotating);
  const completeness = assessRatingCompleteness(
    allocatedForRatings.map((participant) => ({
      memberId: participant.id,
      displayName: participant.name,
      baseRating: participant.baseRating,
      attackRating: participant.attackRating,
      defenseRating: participant.defenseRating,
      physicalRating: participant.physicalRating,
    })),
  );
  const advancedUi: AdvancedDrawUi = {
    flagEnabled: formation.advancedDrawBalancingEnabled,
    ratingsComplete: completeness.complete,
    missingLabels: completeness.missing.map((row) => {
      const who = row.displayName ?? row.memberId;
      return `${who} (${row.missing.join(", ")})`;
    }),
  };

  return (
    <section className="flex flex-col gap-4">
      <div>
        <Link href={`/admin/sessions/${sessionId}`} className={shellBackLink}>
          ‹ Sessão
        </Link>
        <h1 className={darkTitle}>Sorteio</h1>
        <p className={`capitalize ${shellSubtext}`}>
          {formatSessionTitle(board.session.startsAt, timeZone)}
          {extraordinaryLabel(board.session.origin) ? ` · ${extraordinaryLabel(board.session.origin)}` : ""}
        </p>
        {formation.hasMatches && (
          <p className={`mt-2 ${darkAlertWarn}`}>
            As partidas já começaram: o sorteio e os times são histórico e não mudam mais.
          </p>
        )}
      </div>

      {canOperateMatches && <OperateMatchesLink sessionId={sessionId} />}

      <section className={`flex flex-col gap-3 ${darkCardPad}`}>
        <h2 className="font-medium text-white">Formação</h2>
        <p className={darkBody}>
          {participants} participantes ·{" "}
          {plan.ok
            ? `${plan.teamCount} times de ${formation.teamSize}${plan.rotatorsRequired > 0 ? ` + ${plan.rotatorsRequired} rotativo(s)` : ""}`
            : plan.error}
        </p>
        {beforeDeadline && !draw && (
          <p className="text-sm text-amber-100">
            {earlyAllowed
              ? `Sessão cheia: o sorteio pode ser antecipado, antes do prazo dos mensalistas (${formatDateTime(formation.priorityDeadlineAt, timeZone)}).${
                  overflowRange ? " Antes do prazo, só a formação com rotativos; times fixos só depois dele." : ""
                }`
              : `${EARLY_DRAW_REQUIREMENT} Caso contrário, o sorteio e a formação ficam disponíveis depois do prazo.`}
          </p>
        )}
        {(overflowRange || formation.overflowMode) && (
          <OverflowModeForm
            sessionId={sessionId}
            current={formation.overflowMode}
            disabled={!canCommand || draw !== null || (beforeDeadline && !earlyAllowed)}
            fixedDisabled={beforeDeadline}
          />
        )}
        {showRotators && (
          <div className="flex flex-col gap-2">
            <p className={darkBody}>
              Rotativos marcados: {rotatorsMarked} de {plan.rotatorsRequired}. O algoritmo não escolhe rotativos.
            </p>
            <div className="grid gap-2 sm:grid-cols-2">
              {formation.participants.map((participant) => (
                <RotatorToggle
                  key={participant.id}
                  sessionId={sessionId}
                  registrationId={participant.id}
                  name={participant.name}
                  rotating={participant.isRotating}
                  disabled={!canCommand || draw !== null}
                />
              ))}
            </div>
          </div>
        )}
        {!draw && canCommand && (!beforeDeadline || earlyAllowed) && plan.ok && (
          <GenerateDrawForm sessionId={sessionId} early={beforeDeadline} advanced={advancedUi} />
        )}
      </section>

      {draw ? (
        <ActiveDraw
          teamSize={formation.teamSize}
          draw={draw}
          sessionId={sessionId}
          canCommand={canCommand}
          timeZone={timeZone}
          advanced={advancedUi}
        />
      ) : (
        <p className={shellMuted}>Nenhum sorteio ativo.</p>
      )}

      {history.length > 0 && (
        <section className="flex flex-col gap-2">
          <h2 className={shellSectionLabel}>Sorteios invalidados ({history.length})</h2>
          {history.map((old) => (
            <details key={old.id} className={darkCardPad}>
              <summary className="cursor-pointer text-sm text-white/80">
                Sorteio {old.sequence} · invalidado{" "}
                {old.invalidatedAt ? formatDateTime(old.invalidatedAt, timeZone) : ""}
              </summary>
              <div className="mt-3 flex flex-col gap-3">
                <p className={darkMuted}>Motivo: {old.invalidationReason}</p>
                {old.winningOptionId && (
                  <p className={darkMuted}>
                    Era o oficial: opção {old.options.find((option) => option.id === old.winningOptionId)?.label}.
                  </p>
                )}
                <div className="grid gap-3 md:grid-cols-2">
                  {old.options.map((option) => (
                    <OptionCard
                      key={option.id}
                      option={option}
                      official={option.id === old.winningOptionId}
                      mine={false}
                    />
                  ))}
                </div>
              </div>
            </details>
          ))}
        </section>
      )}
    </section>
  );
}

function ActiveDraw({
  teamSize,
  draw,
  sessionId,
  canCommand,
  timeZone,
  advanced,
}: {
  teamSize: number;
  draw: DrawView;
  sessionId: string;
  canCommand: boolean;
  timeZone: string;
  advanced: AdvancedDrawUi;
}) {
  const totalVotes = draw.options.reduce((sum, option) => sum + option.votes, 0);
  const usedStrategy =
    balancingStrategyLabel(draw.balancingStrategy) ??
    balancingStrategyLabel(draw.balanceDiagnostics?.usedStrategy ?? null);
  const diag = draw.balanceDiagnostics;
  return (
    <section className="flex flex-col gap-3">
      <div>
        <h2 className={shellTitleMd}>Sorteio {draw.sequence}</h2>
        <p className={shellSubtext}>{draw.status === "PRE_VOTING" ? "Pré-votação · somente administradores" : drawStatusText(draw)}</p>
        <p className={shellMutedXs}>
          Gerado {formatDateTime(draw.createdAt, timeZone)}
          {draw.optionDistance !== null &&
            ` · diferença entre as opções de votação: ${draw.optionDistance} jogadores (mínimo ${draw.minOptionDifference})`}
        </p>
        {draw.algorithmVersion && (
          <p className={`mt-1 ${shellMutedXs}`}>
            Algoritmo: {draw.algorithmVersion}
            {usedStrategy ? ` · estratégia de equilíbrio: ${usedStrategy}` : ""}
            {diag?.usedAlgorithm === "balance-v2" && diag.advancedFlagEnabled
              ? " · equilíbrio avançado não aplicado"
              : ""}
          </p>
        )}
        {diag?.fallbackReason && (
          <p className={`mt-1 text-sm text-amber-100/90`}>{diag.fallbackReason}</p>
        )}
        {draw.status === "VOTING" && (
          <p className={`mt-1 ${shellSubtext}`}>
            {totalVotes} de {draw.eligibleVoters} mensalistas elegíveis votaram nas opções de times
            {draw.ignoredVotes > 0 ? ` (${draw.ignoredVotes} voto(s) de quem deixou de ser elegível não contam)` : ""}.
          </p>
        )}
      </div>

      {canCommand && draw.status === "VOTING" && <CloseVotingForm sessionId={sessionId} drawId={draw.id} />}
      {canCommand && draw.status === "TIED" && (
        <ResolveTieForm
          sessionId={sessionId}
          drawId={draw.id}
          options={draw.options.map((option) => ({
            value: option.id,
            label: `Opção ${option.label} (${option.votes} votos)`,
          }))}
        />
      )}

      {draw.status === "PRE_VOTING" && <OverlapWarning draw={draw} teamSize={teamSize} />}
      {canCommand && draw.status === "PRE_VOTING" ? <DraftEditor key={draw.id} draw={draw} sessionId={sessionId} /> :
      <div className="grid gap-3 md:grid-cols-2">
        {draw.options.map((option) => (
          <OptionCard
            key={option.id}
            option={option}
            official={option.id === draw.winningOptionId}
            mine={false}
          />
        ))}
      </div>}

      {canCommand && (
        <InvalidateDrawForm
          sessionId={sessionId}
          drawId={draw.id}
          decided={draw.status === "DECIDED"}
          draftRevision={draw.status === "PRE_VOTING" ? draw.revision ?? 0 : undefined}
          advanced={advanced}
        />
      )}
    </section>
  );
}
