"use server";

import { refresh } from "next/cache";
import { requireAdminAction, requireViewer } from "@/server/auth/dal";
import { formText } from "@/server/auth/validation";
import { UserFacingError } from "@/server/errors";
import { isUuid } from "@/server/modules/members/validation";
import {
  approveBirthdayDraft,
  cancelBirthdayDraft,
  closeBirthdaySelectionWindow,
  confirmBirthdayDraft,
  createOrResetBirthdayDraft,
  openBirthdaySelectionWindow,
  rejectBirthdayDraft,
  setBirthdayPicks,
} from "./service";

export type BirthdayActionState =
  | { status: "error"; error: string }
  | { status: "done"; message: string }
  | undefined;

const INVALID = { status: "error" as const, error: "Requisição inválida." };
const UNEXPECTED = "Não foi possível concluir agora. Tente novamente.";

function failure(scope: string, error: unknown): BirthdayActionState {
  if (error instanceof UserFacingError) return { status: "error", error: error.message };
  console.error(scope, error);
  return { status: "error", error: UNEXPECTED };
}

function readIds(formData: FormData, key: string): string[] {
  return formData
    .getAll(key)
    .map((v) => String(v).trim())
    .filter((v) => isUuid(v));
}

export async function createBirthdayDraftAction(
  _prev: BirthdayActionState,
  formData: FormData,
): Promise<BirthdayActionState> {
  const viewer = await requireAdminAction();
  const sessionId = formText(formData, "sessionId");
  if (!isUuid(sessionId)) return INVALID;
  const celebrants = readIds(formData, "celebrantMemberId");
  try {
    await createOrResetBirthdayDraft(viewer, sessionId, celebrants);
    refresh();
    return { status: "done", message: "Panela criada." };
  } catch (error) {
    return failure("createBirthdayDraftAction", error);
  }
}

export async function openBirthdayWindowAction(
  _prev: BirthdayActionState,
  formData: FormData,
): Promise<BirthdayActionState> {
  const viewer = await requireAdminAction();
  const sessionId = formText(formData, "sessionId");
  if (!isUuid(sessionId)) return INVALID;
  try {
    await openBirthdaySelectionWindow(viewer, sessionId);
    refresh();
    return { status: "done", message: "Janela de seleção aberta." };
  } catch (error) {
    return failure("openBirthdayWindowAction", error);
  }
}

export async function closeBirthdayWindowAction(
  _prev: BirthdayActionState,
  formData: FormData,
): Promise<BirthdayActionState> {
  const viewer = await requireAdminAction();
  const sessionId = formText(formData, "sessionId");
  if (!isUuid(sessionId)) return INVALID;
  try {
    await closeBirthdaySelectionWindow(viewer, sessionId);
    refresh();
    return { status: "done", message: "Janela de seleção fechada." };
  } catch (error) {
    return failure("closeBirthdayWindowAction", error);
  }
}

export async function setBirthdayPicksAction(
  _prev: BirthdayActionState,
  formData: FormData,
): Promise<BirthdayActionState> {
  const viewer = await requireViewer();
  const sessionId = formText(formData, "sessionId");
  const versionRaw = formText(formData, "expectedVersion");
  const expectedVersion = Number(versionRaw);
  if (!isUuid(sessionId) || !Number.isInteger(expectedVersion) || expectedVersion < 1) return INVALID;
  const picks = readIds(formData, "pickMemberId");
  try {
    const result = await setBirthdayPicks(viewer, sessionId, picks, expectedVersion);
    refresh();
    return {
      status: "done",
      message: result.unchanged ? "Seleção inalterada." : "Seleção atualizada.",
    };
  } catch (error) {
    return failure("setBirthdayPicksAction", error);
  }
}

export async function confirmBirthdayDraftAction(
  _prev: BirthdayActionState,
  formData: FormData,
): Promise<BirthdayActionState> {
  const viewer = await requireViewer();
  const sessionId = formText(formData, "sessionId");
  const expectedVersion = Number(formText(formData, "expectedVersion"));
  if (!isUuid(sessionId) || !Number.isInteger(expectedVersion)) return INVALID;
  try {
    const result = await confirmBirthdayDraft(viewer, sessionId, expectedVersion);
    refresh();
    return {
      status: "done",
      message: result.submitted
        ? "Panela enviada ao admin."
        : "Confirmação registrada. Aguarde o outro aniversariante.",
    };
  } catch (error) {
    return failure("confirmBirthdayDraftAction", error);
  }
}

export async function approveBirthdayDraftAction(
  _prev: BirthdayActionState,
  formData: FormData,
): Promise<BirthdayActionState> {
  const viewer = await requireAdminAction();
  const sessionId = formText(formData, "sessionId");
  if (!isUuid(sessionId)) return INVALID;
  const note = formText(formData, "note").trim();
  try {
    const result = await approveBirthdayDraft(viewer, sessionId, note || undefined);
    refresh();
    const warn = result.strength.overTarget
      ? ` (acima do alvo: ${result.strength.teamSum} vs ${result.strength.target.toFixed(2)})`
      : "";
    return { status: "done", message: `Panela aprovada${warn}.` };
  } catch (error) {
    return failure("approveBirthdayDraftAction", error);
  }
}

export async function rejectBirthdayDraftAction(
  _prev: BirthdayActionState,
  formData: FormData,
): Promise<BirthdayActionState> {
  const viewer = await requireAdminAction();
  const sessionId = formText(formData, "sessionId");
  const reason = formText(formData, "reason");
  if (!isUuid(sessionId)) return INVALID;
  try {
    await rejectBirthdayDraft(viewer, sessionId, reason);
    refresh();
    return { status: "done", message: "Panela rejeitada — peça correção." };
  } catch (error) {
    return failure("rejectBirthdayDraftAction", error);
  }
}

export async function cancelBirthdayDraftAction(
  _prev: BirthdayActionState,
  formData: FormData,
): Promise<BirthdayActionState> {
  const viewer = await requireAdminAction();
  const sessionId = formText(formData, "sessionId");
  const reason = formText(formData, "reason");
  if (!isUuid(sessionId)) return INVALID;
  try {
    await cancelBirthdayDraft(viewer, sessionId, reason);
    refresh();
    return { status: "done", message: "Panela cancelada." };
  } catch (error) {
    return failure("cancelBirthdayDraftAction", error);
  }
}
