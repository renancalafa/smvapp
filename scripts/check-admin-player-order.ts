import assert from "node:assert/strict";
import { comparePlayerRows } from "../src/app/(app)/admin/players/player-order";

const players = [
  { id: "monthly-z", modality: "MONTHLY", status: "ACTIVE", nickname: null, user: { name: "Zélia" } },
  { id: "monthly-b", modality: "MONTHLY", status: "INACTIVE", nickname: null, user: { name: "Bruno" } },
  { id: "daily-b", modality: "DAILY", status: "INACTIVE", nickname: null, user: { name: "Bia" } },
  { id: "daily-z", modality: "DAILY", status: "ACTIVE", nickname: null, user: { name: "Zeca" } },
  { id: "monthly-a", modality: "MONTHLY", status: "ACTIVE", nickname: null, user: { name: "Álvaro", disabledAt: new Date() } },
  { id: "monthly-i", modality: "MONTHLY", status: "INACTIVE", nickname: null, user: { name: "Alice" } },
  { id: "daily-i", modality: "DAILY", status: "INACTIVE", nickname: null, user: { name: "Ana" } },
  { id: "daily-e2", modality: "DAILY", status: "ACTIVE", nickname: "Zé", user: { name: "Éder" } },
  { id: "daily-e1", modality: "DAILY", status: "ACTIVE", nickname: "Bola", user: { name: "Éder", mustChangePassword: true } },
] as const;

function orderedIds(modality: "MONTHLY" | "DAILY") {
  return players.filter((player) => player.modality === modality).sort(comparePlayerRows).map(({ id }) => id);
}

assert.deepEqual(orderedIds("MONTHLY"), ["monthly-a", "monthly-z", "monthly-i", "monthly-b"]);
assert.deepEqual(orderedIds("DAILY"), ["daily-e1", "daily-e2", "daily-z", "daily-i", "daily-b"]);
console.log("Admin player ordering passed for Mensalistas and Diaristas.");
