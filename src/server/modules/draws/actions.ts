"use server";

import { refresh } from "next/cache";
import { requireAdminAction, requireViewer } from "@/server/auth/dal";
import { formText } from "@/server/auth/validation";
import { UserFacingError } from "@/server/errors";
import { isUuid } from "@/server/modules/members/validation";
import { isBalanceV3Strategy, type BalanceV3Strategy } from "@/domain/draw/balance-v3";
import { castVote, closeVoting, generateDraw, invalidateDraw, openDrawVoting, resolveTie, setOverflowMode, setRotating } from "./service";
import { editDraft } from "./pre-voting";

export async function editDraftAction(sessionId: string, formData: FormData): Promise<DrawActionState> {
  const viewer = await requireAdminAction();
  const drawId = formText(formData, "drawId");
  const optionId = formText(formData, "optionId");
  const operationId = formText(formData, "operationId");
  const revision = Number(formText(formData, "revision"));
  const kind = formText(formData, "kind");
  const first = formText(formData, "first") || undefined;
  const second = formText(formData, "second") || undefined;
  if (![sessionId, drawId, optionId, operationId].every(isUuid) || !Number.isSafeInteger(revision) || revision < 0 ||
      (kind !== "swap" && kind !== "undo" && kind !== "restore") ||
      (kind === "swap" && (!first || !second || !isUuid(first) || !isUuid(second)))) return INVALID;
  try {
    await editDraft(viewer, sessionId, { drawId, optionId, operationId, revision, kind, first, second });
    refresh();
    return { status: "done", message: "Composição salva." };
  } catch (error) {
    return failure("editDraftAction", error);
  }
}

export async function openDrawVotingAction(sessionId: string, drawId: string, overrideRevision?: number): Promise<DrawActionState> {
  const viewer = await requireAdminAction();
  if (!isUuid(sessionId) || !isUuid(drawId)) return INVALID;
  try {
    await openDrawVoting(viewer, sessionId, drawId, overrideRevision);
    refresh();
    return { status: "done", message: "Sorteio confirmado." };
  } catch (error) {
    return failure("openDrawVotingAction", error);
  }
}

export type DrawActionState = { status: "error"; error: string } | { status: "done"; message: string } | undefined;

function readBalancingStrategy(formData: FormData): BalanceV3Strategy | null {
  const raw = formText(formData, "balancingStrategy").trim();
  if (!raw) return null;
  return isBalanceV3Strategy(raw) ? raw : null;
}

const UNEXPECTED_ERROR = "Não foi possível concluir agora. Tente novamente em instantes.";
const REASON_MAX_LENGTH = 300;
const INVALID = { status: "error", error: "Requisição inválida." } as const;

function failure(scope: string, error: unknown): DrawActionState {
  if (error instanceof UserFacingError) return { status: "error", error: error.message };
  console.error(scope, error);
  return { status: "error", error: UNEXPECTED_ERROR };
}

function readReason(formData: FormData): string | null {
  const reason = formText(formData, "reason").trim().replace(/\s+/g, " ");
  return reason && reason.length <= REASON_MAX_LENGTH ? reason : null;
}

const REASON_ERROR = { status: "error", error: `Informe o motivo (até ${REASON_MAX_LENGTH} caracteres).` } as const;

export async function castVoteAction(_previous: DrawActionState, formData: FormData): Promise<DrawActionState> {
  const viewer = await requireViewer();
  const sessionId = formText(formData, "sessionId");
  const drawId = formText(formData, "drawId");
  const optionId = formText(formData, "optionId");
  if (!isUuid(sessionId) || !isUuid(drawId) || !isUuid(optionId)) return INVALID;
  try {
    await castVote(viewer, sessionId, drawId, optionId);
    refresh();
    return { status: "done", message: "Voto registrado." };
  } catch (error) {
    return failure("castVoteAction", error);
  }
}

export async function generateDrawAction(_previous: DrawActionState, formData: FormData): Promise<DrawActionState> {
  const viewer = await requireAdminAction();
  const sessionId = formText(formData, "sessionId");
  if (!isUuid(sessionId)) return INVALID;
  const balancingStrategy = readBalancingStrategy(formData);
  const rawStrategy = formText(formData, "balancingStrategy").trim();
  if (rawStrategy && !balancingStrategy) {
    return { status: "error", error: "Estratégia de equilíbrio inválida." };
  }
  try {
    await generateDraw(viewer, sessionId, { balancingStrategy });
    refresh();
    return {
      status: "done",
      message: "Sorteio gerado. Revise os times antes de iniciar a votação.",
    };
  } catch (error) {
    return failure("generateDrawAction", error);
  }
}

export async function closeVotingAction(_previous: DrawActionState, formData: FormData): Promise<DrawActionState> {
  const viewer = await requireAdminAction();
  const sessionId = formText(formData, "sessionId");
  const drawId = formText(formData, "drawId");
  if (!isUuid(sessionId) || !isUuid(drawId)) return INVALID;
  try {
    const status = await closeVoting(viewer, sessionId, drawId);
    refresh();
    return {
      status: "done",
      message: status === "DECIDED" ? "Votação encerrada. Sorteio oficial definido." : "Votação encerrada em empate.",
    };
  } catch (error) {
    return failure("closeVotingAction", error);
  }
}

export async function resolveTieAction(_previous: DrawActionState, formData: FormData): Promise<DrawActionState> {
  const viewer = await requireAdminAction();
  const sessionId = formText(formData, "sessionId");
  const drawId = formText(formData, "drawId");
  const optionId = formText(formData, "optionId");
  const reason = readReason(formData);
  if (!isUuid(sessionId) || !isUuid(drawId)) return INVALID;
  if (!isUuid(optionId)) return { status: "error", error: "Escolha a opção decidida." };
  if (!reason) return REASON_ERROR;
  try {
    await resolveTie(viewer, sessionId, { drawId, optionId, reason });
    refresh();
    return { status: "done", message: "Empate resolvido. Sorteio oficial definido." };
  } catch (error) {
    return failure("resolveTieAction", error);
  }
}

export async function invalidateDrawAction(_previous: DrawActionState, formData: FormData): Promise<DrawActionState> {
  const viewer = await requireAdminAction();
  const sessionId = formText(formData, "sessionId");
  const drawId = formText(formData, "drawId");
  const reason = readReason(formData);
  const regenerate = formText(formData, "regenerate") === "on";
  const draftRevision = formText(formData, "draftRevision");
  const balancingStrategy = readBalancingStrategy(formData);
  const rawStrategy = formText(formData, "balancingStrategy").trim();
  if (rawStrategy && !balancingStrategy) {
    return { status: "error", error: "Estratégia de equilíbrio inválida." };
  }
  if (!isUuid(sessionId) || !isUuid(drawId)) return INVALID;
  if (!reason) return REASON_ERROR;
  try {
    const result = await invalidateDraw(viewer, sessionId, {
      drawId,
      reason,
      regenerate,
      expectedDraftRevision: draftRevision === "" ? undefined : Number(draftRevision),
      balancingStrategy,
    });
    refresh();
    return {
      status: "done",
      message: result.newStatus ? "Sorteio invalidado e novo sorteio gerado." : "Sorteio invalidado.",
    };
  } catch (error) {
    return failure("invalidateDrawAction", error);
  }
}

export async function setOverflowModeAction(_previous: DrawActionState, formData: FormData): Promise<DrawActionState> {
  const viewer = await requireAdminAction();
  const sessionId = formText(formData, "sessionId");
  const mode = formText(formData, "mode");
  if (!isUuid(sessionId) || (mode !== "FIXED_TEAMS" && mode !== "FLEXIBLE_ROTATION")) return INVALID;
  try {
    await setOverflowMode(viewer, sessionId, mode);
    refresh();
    return { status: "done", message: "Formação atualizada." };
  } catch (error) {
    return failure("setOverflowModeAction", error);
  }
}

export async function setRotatingAction(_previous: DrawActionState, formData: FormData): Promise<DrawActionState> {
  const viewer = await requireAdminAction();
  const sessionId = formText(formData, "sessionId");
  const registrationId = formText(formData, "registrationId");
  const rotating = formText(formData, "rotating");
  if (!isUuid(sessionId) || !isUuid(registrationId) || (rotating !== "true" && rotating !== "false")) return INVALID;
  try {
    await setRotating(viewer, sessionId, registrationId, rotating === "true");
    refresh();
    return undefined;
  } catch (error) {
    return failure("setRotatingAction", error);
  }
}
