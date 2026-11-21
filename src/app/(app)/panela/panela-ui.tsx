import {
  darkBadgeGold,
  darkBadgeSuccess,
  darkBadgeWarn,
  darkMutedXs,
  darkSectionLabel,
} from "@/lib/ui/dark-surfaces";

export function GoldStars({
  overall,
  className = "",
}: {
  overall: number;
  className?: string;
}) {
  const n = Math.min(5, Math.max(0, Math.round(overall)));
  return (
    <span
      className={`inline-flex tracking-tight text-smv-gold-bright ${className}`}
      aria-label={`${n} de 5`}
    >
      {"★".repeat(n)}
      <span className="text-white/20">{"★".repeat(Math.max(0, 5 - n))}</span>
    </span>
  );
}

export function PanelaCakeIcon({ className = "size-5" }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={className}
    >
      <path d="M12 8v3" />
      <path d="M12 5.5c.6 0 1 .4 1 1s-.4 1-1 1-1-.4-1-1 .4-1 1-1z" fill="currentColor" stroke="none" />
      <path d="M4 20h16v-2a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2z" />
      <path d="M5 16c1.2-1.2 2.4-1.8 3.5-1.8S11.3 14.8 12 16c.7-1.2 1.9-1.8 3.5-1.8S19.3 14.8 20.5 16" />
      <path d="M6 12.2V11a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v1.2" />
    </svg>
  );
}

export function StatusPill({ status, label }: { status: string; label: string }) {
  const tone =
    status === "FINALIZED"
      ? darkBadgeSuccess
      : status === "REJECTED" || status === "CANCELLED"
        ? darkBadgeWarn
        : status === "SUBMITTED"
          ? darkBadgeGold
          : darkBadgeGold;
  return <span className={tone}>{label}</span>;
}

export function PlayerMiniCard({
  name,
  overall,
  footnote,
}: {
  name: string;
  overall: number;
  footnote?: string;
}) {
  return (
    <div className="flex items-center justify-between gap-3 rounded-xl border border-white/10 bg-black/20 px-3 py-2.5">
      <div className="min-w-0">
        <p className="truncate text-sm font-medium text-smv-cream">{name}</p>
        {footnote ? <p className={darkMutedXs}>{footnote}</p> : null}
      </div>
      <GoldStars overall={overall} className="text-sm" />
    </div>
  );
}

export function StrengthMeter(props: {
  teamSum: number | null;
  target: number;
  overTarget: boolean;
  delta: number | null;
  remaining: number;
  requiredPicks: number;
  selectedCount: number;
}) {
  const deltaLabel =
    props.delta == null
      ? null
      : props.delta > 0
        ? `+${props.delta.toFixed(2)}`
        : props.delta.toFixed(2);

  return (
    <div className="flex flex-col gap-3">
      <div>
        <p className={darkSectionLabel}>Overall</p>
        <div className="mt-2 grid grid-cols-2 gap-2">
          <div className="rounded-xl bg-black/25 px-3 py-2.5 ring-1 ring-white/10">
            <p className={darkMutedXs}>Soma da panela</p>
            <p className="text-lg font-semibold text-smv-cream">
              {props.teamSum == null ? "—" : props.teamSum}
            </p>
          </div>
          <div className="rounded-xl bg-black/25 px-3 py-2.5 ring-1 ring-white/10">
            <p className={darkMutedXs}>Alvo</p>
            <p className="text-lg font-semibold text-smv-gold-bright">
              {props.target.toFixed(2)}
            </p>
          </div>
        </div>
      </div>
      <div className="flex items-center justify-between gap-2 text-sm">
        <span className="text-white/55">Diferença</span>
        <span
          className={
            props.overTarget ? "font-medium text-amber-200" : "font-medium text-smv-cream"
          }
        >
          {deltaLabel ?? "—"}
        </span>
      </div>
      <div className="flex items-center justify-between gap-2 text-sm">
        <span className="text-white/55">Companheiros</span>
        <span className="font-medium text-smv-cream">
          {props.selectedCount}/{props.requiredPicks}
          {props.remaining > 0 ? (
            <span className="text-white/45"> · faltam {props.remaining}</span>
          ) : null}
        </span>
      </div>
      {props.overTarget ? (
        <p className="rounded-lg bg-amber-400/15 px-3 py-2 text-sm text-amber-100 ring-1 ring-amber-300/30">
          Acima do alvo — aviso apenas; o admin ainda pode aprovar.
        </p>
      ) : null}
    </div>
  );
}
