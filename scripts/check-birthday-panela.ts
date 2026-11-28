// SOMENTE DESENVOLVIMENTO: Panela de Aniversário v1 — domínio + balance com time fixo.
//
//   npm run check:birthday-panela
import {
  assertValidCelebrantSelection,
  assertValidPartialPickSelection,
  assertValidPickSelection,
  isEligibleBirthdayCelebrant,
  isEligibleBirthdayPoolMember,
  isEligibleBirthdayTeammate,
  panelaMemberIds,
  requiredPickCount,
} from "../src/domain/birthday/eligibility";
import { groupPlayersByOverall } from "../src/domain/birthday/group-by-overall";
import {
  celebrantPanelaNeedsAttention,
  chooseCelebrantPanelaNav,
} from "../src/domain/birthday/nav";
import {
  assessBirthdayStrength,
  birthdayTeamOverallTarget,
  formatOverallTarget,
} from "../src/domain/birthday/target";
import { generateDrawOptions, type DrawPlayer } from "../src/domain/draw/balance";
import {
  generateDrawOptionsV3,
  type DrawPlayerV3,
  type PreferredRoleValue,
} from "../src/domain/draw/balance-v3";
import { createRng } from "../src/domain/draw/random";
import { toDrawPlayerV3 } from "../src/domain/draw/strength";

const results: { name: string; ok: boolean; detail?: string }[] = [];
function check(name: string, ok: boolean, detail?: string) {
  results.push({ name, ok, detail });
}

function expectThrow(name: string, fn: () => void) {
  try {
    fn();
    check(name, false, "expected throw");
  } catch {
    check(name, true);
  }
}

function eligibilityChecks() {
  check(
    "participante elegível",
    isEligibleBirthdayPoolMember({
      memberId: "a",
      status: "PARTICIPANT",
      isRotating: false,
      attendance: "PRESENT",
      baseRating: 3,
    }),
  );
  check(
    "rotativo excluído",
    !isEligibleBirthdayPoolMember({
      memberId: "a",
      status: "PARTICIPANT",
      isRotating: true,
      attendance: null,
      baseRating: 3,
    }),
  );
  check(
    "ausente excluído",
    !isEligibleBirthdayPoolMember({
      memberId: "a",
      status: "PARTICIPANT",
      isRotating: false,
      attendance: "ABSENT",
      baseRating: 3,
    }),
  );
  check(
    "waitlist excluído",
    !isEligibleBirthdayPoolMember({
      memberId: "a",
      status: "WAITLISTED",
      isRotating: false,
      attendance: null,
      baseRating: 3,
    }),
  );
  check(
    "celebrante mensalista elegível",
    isEligibleBirthdayCelebrant({
      memberId: "a",
      status: "PARTICIPANT",
      isRotating: false,
      attendance: "PRESENT",
      baseRating: 3,
      modality: "MONTHLY",
    }),
  );
  check(
    "celebrante diarista excluído (Ciron não pode ser aniversariante)",
    !isEligibleBirthdayCelebrant({
      memberId: "csz",
      status: "PARTICIPANT",
      isRotating: false,
      attendance: "PRESENT",
      baseRating: 5,
      modality: "DAILY",
    }),
  );
  check(
    "companheiro diarista elegível (Guiga pode escolher Ciron)",
    isEligibleBirthdayTeammate({
      memberId: "csz",
      status: "PARTICIPANT",
      isRotating: false,
      attendance: "PRESENT",
      baseRating: 5,
      modality: "DAILY",
    }),
  );
  check(
    "companheiro mensalista elegível",
    isEligibleBirthdayTeammate({
      memberId: "a",
      status: "PARTICIPANT",
      isRotating: false,
      attendance: "PRESENT",
      baseRating: 3,
      modality: "MONTHLY",
    }),
  );

  check("1 celebrante → 4 picks (teamSize 5)", requiredPickCount({ celebrantCount: 1, teamSize: 5 }) === 4);
  check("2 celebrantes → 3 picks", requiredPickCount({ celebrantCount: 2, teamSize: 5 }) === 3);
  expectThrow("0 celebrantes inválido", () => requiredPickCount({ celebrantCount: 0, teamSize: 5 }));
  expectThrow("3 celebrantes inválido", () => requiredPickCount({ celebrantCount: 3, teamSize: 5 }));

  const eligible = new Set(["c1", "c2", "p1", "p2", "p3", "p4", "p5"]);
  assertValidCelebrantSelection({ celebrantIds: ["c1"], eligibleIds: eligible });
  assertValidCelebrantSelection({ celebrantIds: ["c1", "c2"], eligibleIds: eligible });
  expectThrow("celebrante duplicado", () =>
    assertValidCelebrantSelection({ celebrantIds: ["c1", "c1"], eligibleIds: eligible }),
  );
  expectThrow("celebrante fora do pool", () =>
    assertValidCelebrantSelection({ celebrantIds: ["x"], eligibleIds: eligible }),
  );

  assertValidPartialPickSelection({
    celebrantIds: ["c1"],
    pickIds: [],
    eligibleIds: eligible,
    teamSize: 5,
  });
  assertValidPartialPickSelection({
    celebrantIds: ["c1"],
    pickIds: ["p1", "p2"],
    eligibleIds: eligible,
    teamSize: 5,
  });
  assertValidPartialPickSelection({
    celebrantIds: ["c1"],
    pickIds: ["p1", "p2", "p3", "p4"],
    eligibleIds: eligible,
    teamSize: 5,
  });
  expectThrow("autosave acima do máximo", () =>
    assertValidPartialPickSelection({
      celebrantIds: ["c1"],
      pickIds: ["p1", "p2", "p3", "p4", "p5"],
      eligibleIds: eligible,
      teamSize: 5,
    }),
  );
  expectThrow("autosave com celebrante como pick", () =>
    assertValidPartialPickSelection({
      celebrantIds: ["c1"],
      pickIds: ["c1"],
      eligibleIds: eligible,
      teamSize: 5,
    }),
  );

  assertValidPickSelection({
    celebrantIds: ["c1"],
    pickIds: ["p1", "p2", "p3", "p4"],
    eligibleIds: eligible,
    teamSize: 5,
  });
  assertValidPickSelection({
    celebrantIds: ["c1", "c2"],
    pickIds: ["p1", "p2", "p3"],
    eligibleIds: eligible,
    teamSize: 5,
  });
  expectThrow("pick de celebrante", () =>
    assertValidPickSelection({
      celebrantIds: ["c1"],
      pickIds: ["c1", "p1", "p2", "p3"],
      eligibleIds: eligible,
      teamSize: 5,
    }),
  );
  expectThrow("pick duplicado", () =>
    assertValidPickSelection({
      celebrantIds: ["c1"],
      pickIds: ["p1", "p1", "p2", "p3"],
      eligibleIds: eligible,
      teamSize: 5,
    }),
  );
  expectThrow("contagem de picks errada", () =>
    assertValidPickSelection({
      celebrantIds: ["c1"],
      pickIds: ["p1", "p2", "p3"],
      eligibleIds: eligible,
      teamSize: 5,
    }),
  );
  expectThrow("confirmação exige picks completos", () =>
    assertValidPickSelection({
      celebrantIds: ["c1"],
      pickIds: ["p1"],
      eligibleIds: eligible,
      teamSize: 5,
    }),
  );

  const ids = panelaMemberIds({ celebrantIds: ["c1", "c2"], pickIds: ["p1", "p2", "p3"] });
  check("panelaMemberIds ordem celebrantes+picks", ids.join(",") === "c1,c2,p1,p2,p3");
}

function targetChecks() {
  const overalls = [5, 5, 4, 4, 4, 3, 3, 3, 3, 2, 2, 2, 2, 2, 1, 1, 1, 1, 4, 3];
  const target = birthdayTeamOverallTarget({ participantOveralls: overalls, numberOfTeams: 4 });
  check("target = soma/times", Math.abs(target - overalls.reduce((a, b) => a + b, 0) / 4) < 1e-9);
  check("formatOverallTarget 2 casas", formatOverallTarget(target) === target.toFixed(2));
  check("não arredonda silenciosamente o alvo bruto", target !== Math.round(target) || Number.isInteger(target));

  const strong = assessBirthdayStrength({
    teamOveralls: [5, 5, 5, 4, 4],
    participantOveralls: overalls,
    numberOfTeams: 4,
  });
  check("overTarget true quando soma > alvo", strong.overTarget === strong.teamSum > strong.target);
  check("delta = teamSum - target", Math.abs(strong.delta - (strong.teamSum - strong.target)) < 1e-9);

  const weak = assessBirthdayStrength({
    teamOveralls: [1, 1, 1, 2, 2],
    participantOveralls: overalls,
    numberOfTeams: 4,
  });
  check("abaixo do alvo não avisa", weak.overTarget === false);
}

function fixedTeamBalanceV2() {
  const fixed: DrawPlayer[] = [
    { id: "b1", strength: 5 },
    { id: "b2", strength: 5 },
    { id: "b3", strength: 4 },
    { id: "b4", strength: 4 },
    { id: "b5", strength: 3 },
  ];
  const rest: DrawPlayer[] = Array.from({ length: 15 }, (_, i) => ({
    id: `r${i + 1}`,
    strength: [5, 4, 3, 3, 2, 2, 1, 4, 3, 2, 5, 1, 3, 2, 4][i]!,
  }));
  const generated = generateDrawOptions({
    players: rest,
    teamCount: 3,
    teamSize: 5,
    optionsCount: 2,
    minDifference: 3,
    rng: createRng("panela-v2-seed"),
    fixedTeam: fixed,
  });
  check("v2: 2 opções", generated.options.length === 2);
  for (const [idx, option] of generated.options.entries()) {
    const first = option.teams[0]!.map((p) => p.id).join(",");
    check(`v2 opção ${idx}: panela imutável na posição 0`, first === "b1,b2,b3,b4,b5");
    check(`v2 opção ${idx}: 4 times`, option.teams.length === 4);
    const flat = option.teams.flat().map((p) => p.id);
    check(`v2 opção ${idx}: sem duplicata`, new Set(flat).size === flat.length);
    for (const id of fixed.map((p) => p.id)) {
      check(
        `v2 opção ${idx}: ${id} só na panela`,
        option.teams.slice(1).every((t) => !t.some((p) => p.id === id)),
      );
    }
  }
  // Diversidade só entre times variáveis — panela idêntica não zera distância.
  check(
    "v2: optionDistance >= 3 com panela fixa",
    (generated.optionDistance ?? 0) >= 3,
    `d=${generated.optionDistance}`,
  );
}

function makeV3(
  id: string,
  overall: number,
  attack: number,
  defense: number,
  physical: number,
  preferredRole: PreferredRoleValue | null = null,
): DrawPlayerV3 {
  return toDrawPlayerV3({
    id,
    baseRating: overall,
    attackRating: attack,
    defenseRating: defense,
    physicalRating: physical,
    preferredRole,
  });
}

function fixedTeamBalanceV3(strategy: "A" | "C") {
  const fixed = [
    makeV3("b1", 5, 5, 4, 4, "ATTACKER"),
    makeV3("b2", 4, 4, 4, 3, "DEFENDER"),
    makeV3("b3", 4, 3, 4, 4, null),
    makeV3("b4", 3, 3, 3, 3, null),
    makeV3("b5", 3, 2, 3, 4, "VERSATILE"),
  ];
  const restSpecs: Array<[number, number, number, number, PreferredRoleValue | null]> = [
    [5, 5, 3, 4, "ATTACKER"],
    [5, 4, 5, 3, "DEFENDER"],
    [4, 4, 3, 5, "VERSATILE"],
    [4, 3, 4, 4, null],
    [4, 4, 4, 2, null],
    [3, 3, 3, 3, null],
    [3, 2, 4, 3, "DEFENDER"],
    [3, 3, 2, 4, null],
    [2, 2, 3, 2, null],
    [2, 3, 2, 3, "ATTACKER"],
    [2, 2, 2, 4, "VERSATILE"],
    [1, 1, 2, 2, null],
    [1, 2, 1, 1, null],
    [4, 3, 3, 4, null],
    [3, 4, 3, 2, "ATTACKER"],
  ];
  const rest = restSpecs.map((s, i) => makeV3(`r${i + 1}`, s[0], s[1], s[2], s[3], s[4]));
  const generated = generateDrawOptionsV3({
    players: rest,
    teamCount: 3,
    teamSize: 5,
    optionsCount: 2,
    minDifference: 3,
    rng: createRng(`panela-v3-${strategy}`),
    strategy,
    fixedTeam: fixed,
  });
  check(`v3-${strategy}: 2 opções`, generated.options.length === 2);
  check(`v3-${strategy}: strategy usada`, generated.strategy === strategy);
  for (const [idx, option] of generated.options.entries()) {
    const firstIds = option.teams[0]!.map((p) => p.id);
    check(
      `v3-${strategy} opção ${idx}: panela imutável`,
      firstIds.join(",") === "b1,b2,b3,b4,b5",
    );
  }
  check(
    `v3-${strategy}: optionDistance >= 3`,
    (generated.optionDistance ?? 0) >= 3,
    `d=${generated.optionDistance}`,
  );
}

function uiHelperChecks() {
  const bands = groupPlayersByOverall([
    { memberId: "z", name: "Zeca", overall: 5 },
    { memberId: "a", name: "Ana", overall: 5 },
    { memberId: "c", name: "Ciron", overall: 4 },
    { memberId: "b", name: "Bruno", overall: 3 },
  ]);
  check("agrupa 5→3 estrelas", bands.map((b) => b.overall).join(",") === "5,4,3");
  check(
    "nomes A→Z dentro da faixa 5",
    bands[0]!.players.map((p) => p.name).join(",") === "Ana,Zeca",
  );
  check(
    "label 1 estrela singular",
    groupPlayersByOverall([{ memberId: "x", name: "X", overall: 1 }])[0]!.label ===
      "1 estrela",
  );

  check(
    "atenção só com janela aberta + BUILDING + não confirmou",
    celebrantPanelaNeedsAttention({
      status: "BUILDING",
      selectionWindowOpen: true,
      viewerConfirmed: false,
    }) &&
      !celebrantPanelaNeedsAttention({
        status: "BUILDING",
        selectionWindowOpen: true,
        viewerConfirmed: true,
      }) &&
      !celebrantPanelaNeedsAttention({
        status: "SUBMITTED",
        selectionWindowOpen: false,
        viewerConfirmed: true,
      }),
  );

  const candidates = [
    {
      sessionId: "old-final",
      sessionStatus: "FINISHED",
      status: "FINALIZED",
      selectionWindowOpen: false,
      viewerConfirmed: true,
      updatedAtMs: 100,
    },
    {
      sessionId: "needs-action",
      sessionStatus: "OPEN",
      status: "BUILDING",
      selectionWindowOpen: true,
      viewerConfirmed: false,
      updatedAtMs: 50,
    },
    {
      sessionId: "submitted",
      sessionStatus: "OPEN",
      status: "SUBMITTED",
      selectionWindowOpen: false,
      viewerConfirmed: true,
      updatedAtMs: 200,
    },
  ] as const;
  const [historical, active, submitted] = candidates;
  const finalizedOpen = { ...historical, sessionId: "finalized-open", sessionStatus: "OPEN" } as const;
  const cancelled = { ...active, sessionId: "cancelled", sessionStatus: "CANCELLED" } as const;
  const nav = chooseCelebrantPanelaNav(candidates);
  check("open active Panela is visible", chooseCelebrantPanelaNav([active])?.sessionId === active.sessionId);
  check("finalized and submitted drafts with closed windows are hidden", chooseCelebrantPanelaNav([historical, finalizedOpen, submitted]) === null);
  check("configured Panela stays hidden until selection opens", chooseCelebrantPanelaNav([{ ...active, selectionWindowOpen: false }]) === null);
  check("confirmed celebrant still gets a highlighted link while selection is open", chooseCelebrantPanelaNav([{ ...active, viewerConfirmed: true }])?.attention === true);
  check("reopened selection gets a highlighted link", chooseCelebrantPanelaNav([{ ...active, status: "REJECTED" }])?.attention === true);
  check("finished Panela is hidden", chooseCelebrantPanelaNav([historical]) === null);
  check("cancelled session Panela is hidden even with pending attention", chooseCelebrantPanelaNav([cancelled]) === null);
  check("only historical Panelas are hidden", chooseCelebrantPanelaNav([historical, cancelled]) === null);
  check("terminal sessions cannot outrank an eligible Panela", chooseCelebrantPanelaNav([historical, cancelled, active])?.sessionId === active.sessionId);
  check("cancelled Panela draft stays hidden in an open session", chooseCelebrantPanelaNav([{ ...active, status: "CANCELLED" }]) === null);
  check("nav prioriza ação pendente", nav?.sessionId === "needs-action" && nav.attention === true);
  check(
    "nav href /panela/:id",
    nav?.href === "/panela/needs-action",
  );
}

function main() {
  eligibilityChecks();
  targetChecks();
  uiHelperChecks();
  fixedTeamBalanceV2();
  fixedTeamBalanceV3("A");
  fixedTeamBalanceV3("C");

  const failed = results.filter((r) => !r.ok);
  for (const r of results) {
    const mark = r.ok ? "ok" : "FAIL";
    console.log(`${mark}  ${r.name}${r.detail ? ` — ${r.detail}` : ""}`);
  }
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
  if (failed.length) process.exit(1);
}

main();
