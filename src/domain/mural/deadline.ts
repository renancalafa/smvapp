import { addDays, civilDateInZone, weekdayOf, zonedInstant, type CivilDate } from "@/domain/time/zoned";

/** Segunda-feira 22:00 no fuso do grupo — instante de fechamento do mural. */
export const MURAL_CLOSE_WEEKDAY = "MONDAY" as const;
export const MURAL_CLOSE_MINUTE_OF_DAY = 22 * 60;

/**
 * Primeira segunda-feira 22:00 (fuso `timeZone`) com instante estritamente posterior a `finishedAt`.
 * Se o encerramento já for nessa segunda após 22:00 (ou exatamente às 22:00), cai na próxima.
 */
export function computeMuralClosesAt(finishedAt: Date, timeZone: string): Date {
  const civil = civilDateInZone(finishedAt, timeZone);
  let candidateDay = nextOrSameWeekday(civil, MURAL_CLOSE_WEEKDAY);
  let closesAt = zonedInstant(candidateDay, MURAL_CLOSE_MINUTE_OF_DAY, timeZone);
  if (closesAt.getTime() <= finishedAt.getTime()) {
    candidateDay = addDays(candidateDay, 7);
    closesAt = zonedInstant(candidateDay, MURAL_CLOSE_MINUTE_OF_DAY, timeZone);
  }
  return closesAt;
}

function nextOrSameWeekday(from: CivilDate, weekday: typeof MURAL_CLOSE_WEEKDAY): CivilDate {
  let cursor = from;
  for (let i = 0; i < 7; i += 1) {
    if (weekdayOf(cursor) === weekday) return cursor;
    cursor = addDays(cursor, 1);
  }
  throw new Error(`weekday ${weekday} not found within 7 days`);
}

/** Janela de publicação ainda aberta. */
export function isMuralPostingOpen(muralClosesAt: Date | null | undefined, now: Date): boolean {
  return muralClosesAt != null && now.getTime() < muralClosesAt.getTime();
}
