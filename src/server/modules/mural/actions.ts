"use server";

import { refresh } from "next/cache";
import { requireAdminAction, requireViewer } from "@/server/auth/dal";
import { formText } from "@/server/auth/validation";
import { UserFacingError } from "@/server/errors";
import { isUuid } from "@/server/modules/members/validation";
import {
  adminRemoveMuralPost,
  clearMuralReaction,
  createMuralPost,
  deleteOwnMuralPost,
  setMuralReaction,
  updateMuralPost,
} from "./service";

export type MuralActionState =
  | { status: "error"; error: string }
  | { status: "done"; message: string }
  | undefined;

const UNEXPECTED_ERROR = "Não foi possível concluir agora. Tente novamente em instantes.";

function failure(scope: string, error: unknown): MuralActionState {
  if (error instanceof UserFacingError) return { status: "error", error: error.message };
  console.error(scope, error);
  return { status: "error", error: UNEXPECTED_ERROR };
}

function readTargetIds(formData: FormData): string[] {
  const values = formData.getAll("targetMemberIds").flatMap((value) => {
    if (typeof value !== "string") return [];
    return value
      .split(",")
      .map((part) => part.trim())
      .filter(Boolean);
  });
  return [...new Set(values)].filter((id) => isUuid(id));
}

export async function createMuralPostAction(
  _previous: MuralActionState,
  formData: FormData,
): Promise<MuralActionState> {
  const viewer = await requireViewer();
  const sessionId = formText(formData, "sessionId");
  const body = formText(formData, "body");
  if (!isUuid(sessionId)) return { status: "error", error: "Requisição inválida." };
  try {
    await createMuralPost(viewer, {
      sessionId,
      body,
      targetMemberIds: readTargetIds(formData),
    });
    refresh();
    return { status: "done", message: "Lamentação publicada." };
  } catch (error) {
    return failure("createMuralPostAction", error);
  }
}

export async function updateMuralPostAction(
  _previous: MuralActionState,
  formData: FormData,
): Promise<MuralActionState> {
  const viewer = await requireViewer();
  const postId = formText(formData, "postId");
  const body = formText(formData, "body");
  const expectedUpdatedAt = formText(formData, "expectedUpdatedAt");
  if (!isUuid(postId) || !expectedUpdatedAt) {
    return { status: "error", error: "Requisição inválida." };
  }
  try {
    await updateMuralPost(viewer, {
      postId,
      body,
      targetMemberIds: readTargetIds(formData),
      expectedUpdatedAt,
    });
    refresh();
    return { status: "done", message: "Lamentação atualizada." };
  } catch (error) {
    return failure("updateMuralPostAction", error);
  }
}

export async function deleteOwnMuralPostAction(
  _previous: MuralActionState,
  formData: FormData,
): Promise<MuralActionState> {
  const viewer = await requireViewer();
  const postId = formText(formData, "postId");
  if (!isUuid(postId)) return { status: "error", error: "Requisição inválida." };
  try {
    await deleteOwnMuralPost(viewer, postId);
    refresh();
    return { status: "done", message: "Lamentação apagada." };
  } catch (error) {
    return failure("deleteOwnMuralPostAction", error);
  }
}

export async function adminRemoveMuralPostAction(
  _previous: MuralActionState,
  formData: FormData,
): Promise<MuralActionState> {
  const viewer = await requireAdminAction();
  const postId = formText(formData, "postId");
  const reason = formText(formData, "reason");
  if (!isUuid(postId)) return { status: "error", error: "Requisição inválida." };
  try {
    await adminRemoveMuralPost(viewer, { postId, reason });
    refresh();
    return { status: "done", message: "Lamentação removida." };
  } catch (error) {
    return failure("adminRemoveMuralPostAction", error);
  }
}

export async function setMuralReactionAction(
  _previous: MuralActionState,
  formData: FormData,
): Promise<MuralActionState> {
  const viewer = await requireViewer();
  const postId = formText(formData, "postId");
  const kind = formText(formData, "kind");
  if (!isUuid(postId) || (kind !== "LIKE" && kind !== "DISLIKE")) {
    return { status: "error", error: "Requisição inválida." };
  }
  try {
    await setMuralReaction(viewer, { postId, kind });
    refresh();
    return { status: "done", message: "Reação registrada." };
  } catch (error) {
    return failure("setMuralReactionAction", error);
  }
}

export async function clearMuralReactionAction(
  _previous: MuralActionState,
  formData: FormData,
): Promise<MuralActionState> {
  const viewer = await requireViewer();
  const postId = formText(formData, "postId");
  if (!isUuid(postId)) return { status: "error", error: "Requisição inválida." };
  try {
    await clearMuralReaction(viewer, postId);
    refresh();
    return { status: "done", message: "Reação removida." };
  } catch (error) {
    return failure("clearMuralReactionAction", error);
  }
}
