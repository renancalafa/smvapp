import "server-only";
import { isMuralPostingOpen } from "@/domain/mural/deadline";
import { visibleMuralPostWhere } from "@/domain/mural/rules";
import type { MuralReactionKind } from "@/generated/prisma/client";
import type { Viewer } from "@/server/auth/dal";
import { db } from "@/server/db";

export type MuralSort = "newest" | "liked";

export type MuralSessionOption = {
  id: string;
  scheduledFor: Date;
  startsAt: Date;
  muralOpenedAt: Date;
  muralClosesAt: Date;
};

export type MuralMemberChip = {
  memberId: string;
  displayName: string;
};

export type MuralPostView = {
  id: string;
  body: string;
  createdAt: Date;
  updatedAt: Date;
  author: MuralMemberChip;
  targets: MuralMemberChip[];
  likeCount: number;
  dislikeCount: number;
  viewerReaction: MuralReactionKind | null;
  canEdit: boolean;
  canDelete: boolean;
  canModerate: boolean;
};

export type MuralPageData = {
  sessions: MuralSessionOption[];
  selected: MuralSessionOption | null;
  postingOpen: boolean;
  canPublish: boolean;
  presentPeers: MuralMemberChip[];
  posts: MuralPostView[];
  sort: MuralSort;
};

function displayName(nickname: string | null, name: string): string {
  return nickname?.trim() || name;
}

export async function listMuralSessions(groupId: string): Promise<MuralSessionOption[]> {
  const rows = await db.gameSession.findMany({
    where: {
      groupId,
      status: "FINISHED",
      muralOpenedAt: { not: null },
      muralClosesAt: { not: null },
    },
    orderBy: [{ finishedAt: "desc" }, { startsAt: "desc" }],
    select: {
      id: true,
      scheduledFor: true,
      startsAt: true,
      muralOpenedAt: true,
      muralClosesAt: true,
    },
  });
  return rows.map((row) => ({
    id: row.id,
    scheduledFor: row.scheduledFor,
    startsAt: row.startsAt,
    muralOpenedAt: row.muralOpenedAt!,
    muralClosesAt: row.muralClosesAt!,
  }));
}

export async function getMuralPageData(
  viewer: Viewer,
  options: { sessionId?: string | null; sort?: MuralSort | null },
): Promise<MuralPageData> {
  const sort: MuralSort = options.sort === "liked" ? "liked" : "newest";
  const sessions = await listMuralSessions(viewer.group.id);
  const selected =
    (options.sessionId ? sessions.find((s) => s.id === options.sessionId) : null) ?? sessions[0] ?? null;

  if (!selected) {
    return {
      sessions,
      selected: null,
      postingOpen: false,
      canPublish: false,
      presentPeers: [],
      posts: [],
      sort,
    };
  }

  const now = new Date();
  const postingOpen = isMuralPostingOpen(selected.muralClosesAt, now);
  const isAdmin = viewer.member.role === "ADMIN";

  const presentRegs = await db.sessionRegistration.findMany({
    where: {
      gameSessionId: selected.id,
      status: "PARTICIPANT",
      attendance: "PRESENT",
    },
    select: {
      memberId: true,
      member: { select: { nickname: true, user: { select: { name: true } } } },
    },
    orderBy: { member: { user: { name: "asc" } } },
  });

  const presentIds = new Set(presentRegs.map((r) => r.memberId));
  const canPublish = postingOpen && presentIds.has(viewer.member.id);
  const presentPeers: MuralMemberChip[] = presentRegs
    .filter((r) => r.memberId !== viewer.member.id)
    .map((r) => ({
      memberId: r.memberId,
      displayName: displayName(r.member.nickname, r.member.user.name),
    }));

  const postsRaw = await db.muralPost.findMany({
    where: { gameSessionId: selected.id, groupId: viewer.group.id, ...visibleMuralPostWhere },
    orderBy: { createdAt: "desc" },
    select: {
      id: true,
      body: true,
      createdAt: true,
      updatedAt: true,
      authorMemberId: true,
      author: { select: { id: true, nickname: true, user: { select: { name: true } } } },
      targets: {
        select: {
          memberId: true,
          member: { select: { nickname: true, user: { select: { name: true } } } },
        },
      },
      reactions: {
        select: { memberId: true, kind: true },
      },
    },
  });

  let posts: MuralPostView[] = postsRaw.map((post) => {
    const likeCount = post.reactions.filter((r) => r.kind === "LIKE").length;
    const dislikeCount = post.reactions.filter((r) => r.kind === "DISLIKE").length;
    const viewerReaction = post.reactions.find((r) => r.memberId === viewer.member.id)?.kind ?? null;
    const isAuthor = post.authorMemberId === viewer.member.id;
    return {
      id: post.id,
      body: post.body,
      createdAt: post.createdAt,
      updatedAt: post.updatedAt,
      author: {
        memberId: post.author.id,
        displayName: displayName(post.author.nickname, post.author.user.name),
      },
      targets: post.targets.map((t) => ({
        memberId: t.memberId,
        displayName: displayName(t.member.nickname, t.member.user.name),
      })),
      likeCount,
      dislikeCount,
      viewerReaction,
      canEdit: isAuthor && postingOpen && presentIds.has(viewer.member.id),
      canDelete: isAuthor && postingOpen,
      canModerate: isAdmin,
    };
  });

  if (sort === "liked") {
    posts = [...posts].sort((a, b) => {
      if (b.likeCount !== a.likeCount) return b.likeCount - a.likeCount;
      return b.createdAt.getTime() - a.createdAt.getTime();
    });
  }

  return {
    sessions,
    selected,
    postingOpen,
    canPublish,
    presentPeers,
    posts,
    sort,
  };
}
