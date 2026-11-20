/**
 * Target Overall sum for a birthday team (informational; not a hard limit).
 * target = sum(Overall of eligible draw participants) / numberOfTeams
 */

export function birthdayTeamOverallTarget(input: {
  participantOveralls: readonly number[];
  numberOfTeams: number;
}): number {
  if (input.numberOfTeams < 1) throw new Error("numberOfTeams inválido.");
  const sum = input.participantOveralls.reduce((acc, value) => acc + value, 0);
  return sum / input.numberOfTeams;
}

export function formatOverallTarget(target: number, digits = 2): string {
  return target.toFixed(digits);
}

export function birthdayTeamOverallSum(overalls: readonly number[]): number {
  return overalls.reduce((acc, value) => acc + value, 0);
}

export type BirthdayStrengthWarning = {
  overTarget: boolean;
  teamSum: number;
  target: number;
  delta: number;
};

export function assessBirthdayStrength(input: {
  teamOveralls: readonly number[];
  participantOveralls: readonly number[];
  numberOfTeams: number;
}): BirthdayStrengthWarning {
  const target = birthdayTeamOverallTarget({
    participantOveralls: input.participantOveralls,
    numberOfTeams: input.numberOfTeams,
  });
  const teamSum = birthdayTeamOverallSum(input.teamOveralls);
  const delta = teamSum - target;
  return {
    overTarget: delta > 0,
    teamSum,
    target,
    delta,
  };
}
