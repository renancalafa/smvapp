/**
 * Fail-closed guards for the official SMV Vercel production deploy path.
 * Does not store tokens or credentials. Does not call Vercel by itself.
 */

import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

/** Only authorized production Vercel project. */
export const OFFICIAL_VERCEL_PROJECT_ID = "prj_PqybLKRI8MuSMkMuOQJIBhcZ8lQH";
export const OFFICIAL_VERCEL_PROJECT_NAME = "smvapp";
export const OFFICIAL_PRODUCTION_URL = "https://smvapp-orcin.vercel.app";

export const SMV_ALLOW_PRODUCTION_DEPLOY_ENV = "SMV_ALLOW_PRODUCTION_DEPLOY";
export const PRODUCTION_DEPLOY_APPROVAL = "I_UNDERSTAND";

export class ProductionDeploySafetyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProductionDeploySafetyError";
  }
}

export type VercelProjectLink = {
  projectId: string;
  projectName: string;
  orgId?: string;
};

export type DeployPreflightInput = {
  allowProductionDeploy: string | undefined;
  approvedCommitSha: string | undefined;
  headCommitSha: string | undefined;
  /** Raw `git status --porcelain` output (empty = clean). */
  gitStatusPorcelain: string;
  projectLink: VercelProjectLink | null;
  /** When true, caller intends to run `vercel deploy --prod`. */
  execute: boolean;
  /** Reject preview / non-prod targets. */
  productionTarget: boolean;
};

export type DeployPreflightResult = {
  ok: true;
  approvedCommitSha: string;
  projectId: string;
  projectName: string;
};

function normalizeSha(sha: string | undefined): string | null {
  const trimmed = sha?.trim().toLowerCase() ?? "";
  if (!/^[0-9a-f]{7,40}$/.test(trimmed)) return null;
  return trimmed;
}

export function assertProductionDeployApproved(envValue: string | undefined): void {
  if (envValue?.trim() !== PRODUCTION_DEPLOY_APPROVAL) {
    throw new ProductionDeploySafetyError(
      `Deploy de produção recusado: defina ${SMV_ALLOW_PRODUCTION_DEPLOY_ENV}=${PRODUCTION_DEPLOY_APPROVAL} ` +
        `somente após autorização explícita nesta conversa. ` +
        `Flags não são fronteira de segurança — use o wrapper npm run deploy:production.`,
    );
  }
}

export function assertExactApprovedCommit(
  approvedCommitSha: string | undefined,
  headCommitSha: string | undefined,
): string {
  const approved = normalizeSha(approvedCommitSha);
  const head = normalizeSha(headCommitSha);
  if (!approved) {
    throw new ProductionDeploySafetyError(
      "Deploy recusado: informe o SHA exato do commit aprovado (--commit=<sha>).",
    );
  }
  if (!head) {
    throw new ProductionDeploySafetyError(
      "Deploy recusado: não foi possível ler o HEAD do Git (fail-closed).",
    );
  }
  if (!head.startsWith(approved) && !approved.startsWith(head)) {
    throw new ProductionDeploySafetyError(
      `Deploy recusado: HEAD (${head.slice(0, 12)}) ≠ commit aprovado (${approved.slice(0, 12)}).`,
    );
  }
  return head.length >= approved.length ? head : approved;
}

export function assertCleanWorktree(gitStatusPorcelain: string): void {
  if (gitStatusPorcelain.trim().length > 0) {
    throw new ProductionDeploySafetyError(
      "Deploy recusado: working tree suja. Faça commit ou use um worktree limpo com o SHA aprovado. " +
        "Nunca faça deploy de um dirty tree não revisado.",
    );
  }
}

export function assertOfficialVercelProjectLink(link: VercelProjectLink | null): VercelProjectLink {
  if (!link) {
    throw new ProductionDeploySafetyError(
      "Deploy recusado: .vercel/project.json ausente ou ilegível. " +
        `O worktree deve estar ligado ao projeto oficial ${OFFICIAL_VERCEL_PROJECT_NAME} ` +
        `(${OFFICIAL_VERCEL_PROJECT_ID}). Nunca rode vercel link / vercel deploy de forma a criar projeto novo.`,
    );
  }
  if (link.projectId !== OFFICIAL_VERCEL_PROJECT_ID) {
    throw new ProductionDeploySafetyError(
      `Deploy recusado: projectId ${link.projectId} ≠ oficial ${OFFICIAL_VERCEL_PROJECT_ID}. STOP.`,
    );
  }
  if (link.projectName !== OFFICIAL_VERCEL_PROJECT_NAME) {
    throw new ProductionDeploySafetyError(
      `Deploy recusado: projectName "${link.projectName}" ≠ oficial "${OFFICIAL_VERCEL_PROJECT_NAME}". STOP.`,
    );
  }
  return link;
}

export function assertProductionTarget(productionTarget: boolean): void {
  if (!productionTarget) {
    throw new ProductionDeploySafetyError(
      "Deploy recusado: apenas --prod / production é permitido. Preview deployments não são ambiente de teste SMV.",
    );
  }
}

export function runDeployPreflight(input: DeployPreflightInput): DeployPreflightResult {
  assertProductionDeployApproved(input.allowProductionDeploy);
  assertCleanWorktree(input.gitStatusPorcelain);
  const sha = assertExactApprovedCommit(input.approvedCommitSha, input.headCommitSha);
  const link = assertOfficialVercelProjectLink(input.projectLink);
  assertProductionTarget(input.productionTarget);
  // execute flag is informational for callers; preflight itself never creates projects.
  void input.execute;
  return {
    ok: true,
    approvedCommitSha: sha,
    projectId: link.projectId,
    projectName: link.projectName,
  };
}

export function readVercelProjectLink(cwd: string = process.cwd()): VercelProjectLink | null {
  const file = path.join(cwd, ".vercel", "project.json");
  if (!existsSync(file)) return null;
  try {
    const raw = JSON.parse(readFileSync(file, "utf8")) as {
      projectId?: string;
      projectName?: string;
      orgId?: string;
    };
    if (!raw.projectId || !raw.projectName) return null;
    return {
      projectId: raw.projectId,
      projectName: raw.projectName,
      orgId: raw.orgId,
    };
  } catch {
    return null;
  }
}
