import { maxAllowedTeamOverlap, maxTeamOverlap } from "@/domain/draw/partition";
import type { DrawView } from "@/server/modules/draws/queries";

type Preview = Pick<DrawView, "options" | "optionDistance" | "minOptionDifference">;

export function OverlapWarning({ draw, teamSize }: { draw: Preview; teamSize: number }) {
  const recommended = maxAllowedTeamOverlap(teamSize);
  if (recommended === null || draw.optionDistance === null) return null;

  const partitions = draw.options.map(({ teams }) => teams
    .filter(({ kind }) => kind === "REGULAR")
    .map(({ players }) => players.map(({ memberId }) => memberId)));
  let actual = 0;
  for (let i = 0; i < partitions.length; i++) {
    for (let j = 0; j < i; j++) {
      actual = Math.max(actual, maxTeamOverlap(partitions[i], partitions[j]));
    }
  }
  if (actual <= recommended) return null;

  return (
    <aside role="status" className="rounded-lg border border-amber-400/50 bg-amber-400/10 p-3 text-sm text-amber-100">
      <strong>Sobreposição acima do recomendado</strong>
      <p>Máximo de jogadores em comum entre times de opções diferentes: {actual} (recomendado até {recommended}).</p>
      <p>Diferença entre opções: {draw.optionDistance} (mínimo exigido na geração: {draw.minOptionDifference}).</p>
      <p>Este aviso não impede a votação. Você pode continuar a revisão ou usar “Refazer sorteio”.</p>
    </aside>
  );
}
