"use client";

import { useRouter } from "next/navigation";
import { useActionState, useEffect, useId, useRef, useState, useTransition } from "react";
import type { MuralReactionKind } from "@/generated/prisma/client";
import {
  darkAlertError,
  darkBadge,
  darkBadgeDanger,
  darkBadgeGold,
  darkBadgeSuccess,
  darkBtnGhost,
  darkBtnPrimary,
  darkBtnSecondary,
  darkCard,
  darkControl,
  darkEmpty,
  darkHint,
  darkMuted,
  darkMutedXs,
  darkSectionLabel,
} from "@/lib/ui/dark-surfaces";
import { MURAL_MAX_BODY_LENGTH } from "@/domain/mural/rules";
import {
  adminRemoveMuralPostAction,
  clearMuralReactionAction,
  createMuralPostAction,
  deleteOwnMuralPostAction,
  setMuralReactionAction,
  updateMuralPostAction,
  type MuralActionState,
} from "@/server/modules/mural/actions";
import type { MuralMemberChip, MuralSort } from "@/server/modules/mural/queries";

type PostView = {
  id: string;
  body: string;
  createdAtIso: string;
  updatedAtIso: string;
  createdAtLabel: string;
  author: MuralMemberChip;
  targets: MuralMemberChip[];
  likeCount: number;
  dislikeCount: number;
  viewerReaction: MuralReactionKind | null;
  canEdit: boolean;
  canDelete: boolean;
  canModerate: boolean;
};

type SessionOption = { id: string; label: string };

const idle: MuralActionState = undefined;

export function MuralClient({
  sessions,
  selectedSessionId,
  sort,
  postingOpen,
  deadlineLabel,
  canPublish,
  presentPeers,
  posts,
}: {
  sessions: SessionOption[];
  selectedSessionId: string;
  sort: MuralSort;
  postingOpen: boolean;
  deadlineLabel: string;
  canPublish: boolean;
  presentPeers: MuralMemberChip[];
  posts: PostView[];
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [composerOpen, setComposerOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [moderatingId, setModeratingId] = useState<string | null>(null);
  const showComposer = canPublish && composerOpen;

  function navigate(next: { sessionId?: string; sort?: MuralSort }) {
    const nextSessionId = next.sessionId ?? selectedSessionId;
    if (nextSessionId !== selectedSessionId) {
      setComposerOpen(false);
      setEditingId(null);
      setModeratingId(null);
    }
    const params = new URLSearchParams();
    params.set("sessionId", nextSessionId);
    const nextSort = next.sort ?? sort;
    if (nextSort === "liked") params.set("sort", "liked");
    startTransition(() => {
      router.replace(`/mural?${params.toString()}`, { scroll: false });
    });
  }

  return (
    <div className="flex flex-col gap-4 sm:gap-5">
      <div className={`${darkCard} space-y-3 p-3.5 sm:p-4`}>
        <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between sm:gap-4">
          <label className="flex min-w-0 flex-1 flex-col gap-1">
            <span className={darkSectionLabel}>Sessão</span>
            <select
              className={`${darkControl} min-h-11`}
              value={selectedSessionId}
              disabled={pending}
              onChange={(event) => navigate({ sessionId: event.target.value })}
            >
              {sessions.map((session) => (
                <option key={session.id} value={session.id}>
                  {session.label}
                </option>
              ))}
            </select>
          </label>

          <div
            className="inline-flex w-full shrink-0 rounded-xl border border-white/10 bg-black/20 p-1 sm:w-auto"
            role="group"
            aria-label="Ordenação do mural"
          >
            <button
              type="button"
              className={sortChipClass(sort === "newest")}
              aria-pressed={sort === "newest"}
              onClick={() => navigate({ sort: "newest" })}
            >
              Mais recentes
            </button>
            <button
              type="button"
              className={sortChipClass(sort === "liked")}
              aria-pressed={sort === "liked"}
              onClick={() => navigate({ sort: "liked" })}
            >
              Mais curtidas
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-t border-white/8 pt-3">
          <span className={postingOpen ? darkBadgeSuccess : darkBadge}>
            {postingOpen ? "Aberto" : "Encerrado"}
          </span>
          <p className={darkMuted}>
            {postingOpen ? (
              <>
                Publicações até <span className="text-smv-cream">{deadlineLabel}</span>
              </>
            ) : (
              <>
                Prazo encerrou em <span className="text-smv-cream">{deadlineLabel}</span>
              </>
            )}
          </p>
        </div>
      </div>

      <PublishAction
        canPublish={canPublish}
        postingOpen={postingOpen}
        composerOpen={showComposer}
        sessionId={selectedSessionId}
        presentPeers={presentPeers}
        onOpenComposer={() => {
          setEditingId(null);
          setComposerOpen(true);
        }}
        onCloseComposer={() => setComposerOpen(false)}
      />

      {posts.length === 0 ? (
        <div className={`${darkEmpty} py-10`}>
          <p className="text-base font-medium text-smv-cream">Nenhuma lamentação ainda</p>
          <p className="mt-2 text-sm text-white/55">
            {canPublish
              ? "Seja o primeiro a publicar no mural desta sessão."
              : postingOpen
                ? "Aguarde quem esteve presente publicar."
                : "Não houve publicações neste mural."}
          </p>
        </div>
      ) : (
        <ul className="flex flex-col gap-4">
          {posts.map((post) => (
            <li key={post.id}>
              {editingId === post.id ? (
                <PostForm
                  mode="edit"
                  sessionId={selectedSessionId}
                  peers={presentPeers}
                  post={post}
                  onCancel={() => setEditingId(null)}
                  onDone={() => setEditingId(null)}
                />
              ) : (
                <article className={`${darkCard} overflow-hidden`}>
                  <div className="flex items-start gap-3 px-4 pt-3.5 sm:px-5 sm:pt-4">
                    <AuthorAvatar name={post.author.displayName} />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <p className="truncate text-sm font-semibold text-smv-gold-bright sm:text-base">
                            {post.author.displayName}
                          </p>
                          <p className={`${darkMutedXs} mt-0.5`}>{post.createdAtLabel}</p>
                        </div>
                        {post.canEdit || post.canDelete || post.canModerate ? (
                          <PostActionsMenu
                            post={post}
                            onEdit={() => {
                              setComposerOpen(false);
                              setEditingId(post.id);
                            }}
                            onModerate={() => setModeratingId(post.id)}
                          />
                        ) : null}
                      </div>
                    </div>
                  </div>

                  <div className="space-y-3.5 px-4 pb-1 pt-3 sm:px-5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-[10px] font-medium uppercase tracking-[0.12em] text-white/40">
                        Sobre
                      </span>
                      {post.targets.map((target) => (
                        <span key={target.memberId} className={darkBadgeGold}>
                          {target.displayName}
                        </span>
                      ))}
                    </div>
                    <p className="whitespace-pre-wrap text-base leading-[1.65] text-smv-cream sm:text-[1.05rem] sm:leading-[1.7]">
                      {post.body}
                    </p>
                  </div>

                  <div className="flex items-center justify-between gap-3 border-t border-white/8 px-3 py-2.5 sm:px-4">
                    <ReactionRow post={post} />
                  </div>

                  {moderatingId === post.id ? (
                    <div className="border-t border-white/8 px-4 py-3 sm:px-5">
                      <AdminRemoveForm postId={post.id} onCancel={() => setModeratingId(null)} />
                    </div>
                  ) : null}
                </article>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function PublishAction({
  canPublish,
  postingOpen,
  composerOpen,
  sessionId,
  presentPeers,
  onOpenComposer,
  onCloseComposer,
}: {
  canPublish: boolean;
  postingOpen: boolean;
  composerOpen: boolean;
  sessionId: string;
  presentPeers: MuralMemberChip[];
  onOpenComposer: () => void;
  onCloseComposer: () => void;
}) {
  if (canPublish && composerOpen) {
    return (
      <div className="sticky top-0 z-10 -mx-1 bg-smv-navy-deep/95 px-1 py-1 backdrop-blur-sm sm:static sm:mx-0 sm:bg-transparent sm:p-0 sm:backdrop-blur-none">
        <PostForm
          mode="create"
          sessionId={sessionId}
          peers={presentPeers}
          onCancel={onCloseComposer}
          onDone={onCloseComposer}
        />
      </div>
    );
  }

  if (canPublish) {
    return (
      <div className="sticky top-0 z-10 -mx-1 bg-smv-navy-deep/95 px-1 py-1 backdrop-blur-sm sm:static sm:mx-0 sm:bg-transparent sm:p-0 sm:backdrop-blur-none">
        <button
          type="button"
          className={`${darkBtnPrimary} w-full gap-2 text-base shadow-md shadow-black/25 sm:w-auto sm:min-w-64`}
          onClick={onOpenComposer}
        >
          <span aria-hidden="true" className="text-lg leading-none">
            ✎
          </span>
          Nova lamentação
        </button>
      </div>
    );
  }

  if (postingOpen) {
    return (
      <div className="flex flex-col gap-1.5">
        <button
          type="button"
          disabled
          aria-disabled="true"
          className={`${darkBtnPrimary} w-full cursor-not-allowed gap-2 text-base opacity-45 sm:w-auto sm:min-w-64`}
        >
          <span aria-hidden="true" className="text-lg leading-none">
            ✎
          </span>
          Nova lamentação
        </button>
        <p className={darkMutedXs}>Apenas jogadores presentes nesta sessão podem publicar.</p>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-1.5">
      <button
        type="button"
        disabled
        aria-disabled="true"
        className={`${darkBtnSecondary} w-full cursor-not-allowed text-base opacity-60 sm:w-auto sm:min-w-64`}
      >
        Publicações encerradas
      </button>
      <p className={darkMutedXs}>O prazo de publicação passou. Leitura e reações continuam disponíveis.</p>
    </div>
  );
}

function AuthorAvatar({ name }: { name: string }) {
  const initial = (name.trim().charAt(0) || "?").toUpperCase();
  return (
    <div
      className="flex size-9 shrink-0 items-center justify-center rounded-full bg-smv-gold/20 text-sm font-semibold text-smv-gold-bright ring-1 ring-smv-gold/35 sm:size-10"
      aria-hidden="true"
    >
      {initial}
    </div>
  );
}

/** SVG thumbs avoid emoji font hydration mismatches across Node/browser. */
function ThumbUpIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} fill="currentColor" aria-hidden="true">
      <path d="M2 10.5h4.2V21H2a1 1 0 0 1-1-1v-8.5a1 1 0 0 1 1-1Zm20.2 1.1-1.2 6.2A2.6 2.6 0 0 1 18.45 20H9.7a1.7 1.7 0 0 1-1.7-1.7V9.7c0-.4.15-.78.42-1.08l5.4-6.05a1.35 1.35 0 0 1 2.28.95v3.48h4.55a2.25 2.25 0 0 1 2.21 2.7Z" />
    </svg>
  );
}

function ThumbDownIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} fill="currentColor" aria-hidden="true">
      <path d="M22 13.5h-4.2V3H22a1 1 0 0 1 1 1v8.5a1 1 0 0 1-1 1ZM1.8 12.4l1.2-6.2A2.6 2.6 0 0 1 5.55 4H14.3A1.7 1.7 0 0 1 16 5.7v8.6c0 .4-.15.78-.42 1.08l-5.4 6.05a1.35 1.35 0 0 1-2.28-.95v-3.48H3.35A2.25 2.25 0 0 1 1.14 15.1Z" />
    </svg>
  );
}

function sortChipClass(active: boolean): string {
  return `min-h-10 flex-1 rounded-lg px-3 text-sm font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-smv-gold sm:flex-none ${
    active
      ? "bg-smv-gold/20 text-smv-gold-bright shadow-sm"
      : "text-white/65 hover:bg-white/8 hover:text-smv-cream"
  }`;
}

function PostForm({
  mode,
  sessionId,
  peers,
  post,
  onCancel,
  onDone,
}: {
  mode: "create" | "edit";
  sessionId: string;
  peers: MuralMemberChip[];
  post?: PostView;
  onCancel: () => void;
  onDone: () => void;
}) {
  const action = mode === "create" ? createMuralPostAction : updateMuralPostAction;
  const [state, formAction, pending] = useActionState(action, idle);
  const [selected, setSelected] = useState<string[]>(
    () => post?.targets.map((t) => t.memberId) ?? [],
  );
  const [body, setBody] = useState(post?.body ?? "");

  useEffect(() => {
    if (state?.status === "done") onDone();
  }, [state, onDone]);

  function toggle(memberId: string) {
    setSelected((prev) =>
      prev.includes(memberId) ? prev.filter((id) => id !== memberId) : [...prev, memberId],
    );
  }

  return (
    <form
      action={formAction}
      className={`${darkCard} flex flex-col gap-4 border-smv-gold/25 p-4 shadow-lg shadow-black/20 sm:p-5`}
    >
      <div>
        <p className={darkSectionLabel}>{mode === "create" ? "Nova lamentação" : "Editar lamentação"}</p>
        <p className={`${darkMuted} mt-1`}>Marque um ou mais jogadores presentes e escreva o comentário.</p>
      </div>

      <input type="hidden" name="sessionId" value={sessionId} />
      {post ? (
        <>
          <input type="hidden" name="postId" value={post.id} />
          <input type="hidden" name="expectedUpdatedAt" value={post.updatedAtIso} />
        </>
      ) : null}
      {selected.map((id) => (
        <input key={id} type="hidden" name="targetMemberIds" value={id} />
      ))}

      <fieldset className="flex flex-col gap-2">
        <legend className="text-sm font-medium text-white/75">Jogadores (obrigatório)</legend>
        {peers.length === 0 ? (
          <p className="text-sm text-white/55">Não há outros presentes para marcar.</p>
        ) : (
          <ul className="grid max-h-52 grid-cols-1 gap-1 overflow-y-auto rounded-xl border border-white/10 bg-black/20 p-2 sm:grid-cols-2">
            {peers.map((peer) => {
              const checked = selected.includes(peer.memberId);
              return (
                <li key={peer.memberId}>
                  <label
                    className={`flex min-h-11 cursor-pointer items-center gap-2.5 rounded-lg px-2.5 text-sm transition ${
                      checked ? "bg-smv-gold/15 text-smv-cream" : "text-white/80 hover:bg-white/5"
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggle(peer.memberId)}
                      className="size-4 accent-smv-gold"
                    />
                    <span>{peer.displayName}</span>
                  </label>
                </li>
              );
            })}
          </ul>
        )}
      </fieldset>

      <label className="flex flex-col gap-1.5">
        <span className="text-sm font-medium text-white/75">Comentário</span>
        <textarea
          name="body"
          value={body}
          onChange={(event) => setBody(event.target.value)}
          maxLength={MURAL_MAX_BODY_LENGTH}
          rows={4}
          required
          className={`${darkControl} min-h-28 resize-y`}
          placeholder="Escreva a lamentação…"
        />
        <span className={darkHint}>
          {body.length}/{MURAL_MAX_BODY_LENGTH}
        </span>
      </label>

      {state?.status === "error" ? (
        <p className={darkAlertError} role="alert">
          {state.error}
        </p>
      ) : null}

      <div className="flex flex-wrap gap-2">
        <button
          type="submit"
          disabled={pending || selected.length === 0}
          className={`${darkBtnPrimary} min-h-11 px-5 text-sm`}
        >
          {pending ? "Salvando…" : mode === "create" ? "Publicar" : "Salvar"}
        </button>
        <button
          type="button"
          className={`${darkBtnSecondary} min-h-11 px-4 text-sm`}
          onClick={onCancel}
          disabled={pending}
        >
          Cancelar
        </button>
      </div>
    </form>
  );
}

function ReactionRow({ post }: { post: PostView }) {
  const [likeState, likeAction, likePending] = useActionState(setMuralReactionAction, idle);
  const [dislikeState, dislikeAction, dislikePending] = useActionState(setMuralReactionAction, idle);
  const [clearState, clearAction, clearPending] = useActionState(clearMuralReactionAction, idle);
  const pending = likePending || dislikePending || clearPending;
  const error =
    (likeState?.status === "error" && likeState.error) ||
    (dislikeState?.status === "error" && dislikeState.error) ||
    (clearState?.status === "error" && clearState.error) ||
    null;

  return (
    <div className="flex min-w-0 flex-col gap-1">
      <div className="flex items-center gap-1.5">
        <form action={post.viewerReaction === "LIKE" ? clearAction : likeAction}>
          <input type="hidden" name="postId" value={post.id} />
          {post.viewerReaction === "LIKE" ? null : <input type="hidden" name="kind" value="LIKE" />}
          <button
            type="submit"
            disabled={pending}
            title={post.viewerReaction === "LIKE" ? "Remover curtida" : "Curtir"}
            aria-label={
              post.viewerReaction === "LIKE"
                ? `Remover curtida (${post.likeCount})`
                : `Curtir (${post.likeCount})`
            }
            aria-pressed={post.viewerReaction === "LIKE"}
            className={reactionIconBtn("like", post.viewerReaction === "LIKE")}
          >
            <ThumbUpIcon className="size-4 sm:size-[1.125rem]" />
            <span className="tabular-nums">{post.likeCount}</span>
          </button>
        </form>
        <form action={post.viewerReaction === "DISLIKE" ? clearAction : dislikeAction}>
          <input type="hidden" name="postId" value={post.id} />
          {post.viewerReaction === "DISLIKE" ? null : (
            <input type="hidden" name="kind" value="DISLIKE" />
          )}
          <button
            type="submit"
            disabled={pending}
            title={post.viewerReaction === "DISLIKE" ? "Remover não curtir" : "Não curtir"}
            aria-label={
              post.viewerReaction === "DISLIKE"
                ? `Remover não curtir (${post.dislikeCount})`
                : `Não curtir (${post.dislikeCount})`
            }
            aria-pressed={post.viewerReaction === "DISLIKE"}
            className={reactionIconBtn("dislike", post.viewerReaction === "DISLIKE")}
          >
            <ThumbDownIcon className="size-4 sm:size-[1.125rem]" />
            <span className="tabular-nums">{post.dislikeCount}</span>
          </button>
        </form>
      </div>
      {error ? (
        <p className="text-xs text-red-300" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}

function reactionIconBtn(kind: "like" | "dislike", active: boolean): string {
  const base =
    "inline-flex min-h-11 min-w-[3.25rem] items-center justify-center gap-1.5 rounded-xl px-3 text-sm font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-smv-gold disabled:opacity-50";
  if (kind === "like") {
    return `${base} ${
      active
        ? "bg-emerald-400/30 text-emerald-100 ring-1 ring-emerald-300/70"
        : "bg-emerald-400/12 text-emerald-200/90 ring-1 ring-emerald-300/25 hover:bg-emerald-400/20 hover:text-emerald-100"
    }`;
  }
  return `${base} ${
    active
      ? "bg-red-400/30 text-red-100 ring-1 ring-red-300/70"
      : "bg-red-400/12 text-red-200/90 ring-1 ring-red-300/25 hover:bg-red-400/20 hover:text-red-100"
  }`;
}

function PostActionsMenu({
  post,
  onEdit,
  onModerate,
}: {
  post: PostView;
  onEdit: () => void;
  onModerate: () => void;
}) {
  const [open, setOpen] = useState(false);
  const menuId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const [deleteState, deleteAction, deletePending] = useActionState(deleteOwnMuralPostAction, idle);

  useEffect(() => {
    if (!open) return;
    const onPointer = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div ref={rootRef} className="relative shrink-0">
      <button
        type="button"
        className={`${darkBtnGhost} min-h-9 px-2 text-lg leading-none text-white/55`}
        aria-expanded={open}
        aria-haspopup="menu"
        aria-controls={menuId}
        aria-label="Ações da lamentação"
        onClick={() => setOpen((value) => !value)}
      >
        ···
      </button>
      {open ? (
        <div
          id={menuId}
          role="menu"
          className="absolute right-0 z-20 mt-1 min-w-40 overflow-hidden rounded-xl border border-white/10 bg-smv-navy-card py-1 shadow-xl shadow-black/40"
        >
          {post.canEdit ? (
            <button
              type="button"
              role="menuitem"
              className="flex min-h-10 w-full items-center px-3 text-left text-sm text-smv-cream hover:bg-white/8"
              onClick={() => {
                setOpen(false);
                onEdit();
              }}
            >
              Editar
            </button>
          ) : null}
          {post.canDelete ? (
            <form action={deleteAction}>
              <input type="hidden" name="postId" value={post.id} />
              <button
                type="submit"
                role="menuitem"
                disabled={deletePending}
                className="flex min-h-10 w-full items-center px-3 text-left text-sm text-red-200 hover:bg-red-500/10 disabled:opacity-50"
              >
                {deletePending ? "Apagando…" : "Apagar"}
              </button>
            </form>
          ) : null}
          {post.canModerate ? (
            <button
              type="button"
              role="menuitem"
              className="flex min-h-10 w-full items-center px-3 text-left text-sm text-red-200 hover:bg-red-500/10"
              onClick={() => {
                setOpen(false);
                onModerate();
              }}
            >
              Remover (admin)
            </button>
          ) : null}
        </div>
      ) : null}
      {deleteState?.status === "error" ? (
        <p className="absolute right-0 top-full z-20 mt-1 w-48 rounded-lg bg-red-500/20 px-2 py-1 text-xs text-red-100" role="alert">
          {deleteState.error}
        </p>
      ) : null}
    </div>
  );
}

function AdminRemoveForm({ postId, onCancel }: { postId: string; onCancel: () => void }) {
  const [state, formAction, pending] = useActionState(adminRemoveMuralPostAction, idle);

  useEffect(() => {
    if (state?.status === "done") onCancel();
  }, [state, onCancel]);

  return (
    <form action={formAction} className="flex flex-col gap-3 rounded-xl border border-red-400/30 bg-red-500/5 p-3">
      <input type="hidden" name="postId" value={postId} />
      <div className="flex items-center gap-2">
        <span className={darkBadgeDanger}>Moderação</span>
        <p className="text-sm text-white/70">Remoção exige motivo e fica no histórico de auditoria.</p>
      </div>
      <label className="flex flex-col gap-1.5">
        <span className="text-sm font-medium text-white/75">Motivo da remoção (obrigatório)</span>
        <textarea
          name="reason"
          required
          maxLength={300}
          rows={2}
          className={darkControl}
          placeholder="Explique o motivo…"
        />
      </label>
      {state?.status === "error" ? (
        <p className={darkAlertError} role="alert">
          {state.error}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <button
          type="submit"
          disabled={pending}
          className="inline-flex min-h-10 items-center justify-center rounded-xl bg-red-500/85 px-3 text-sm font-semibold text-white disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-smv-gold"
        >
          {pending ? "Removendo…" : "Confirmar remoção"}
        </button>
        <button type="button" className={`${darkBtnGhost} min-h-10`} onClick={onCancel} disabled={pending}>
          Cancelar
        </button>
      </div>
    </form>
  );
}
