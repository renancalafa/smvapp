import {
  BIRTHDAY_TEAM_COLOR_HEX,
  BIRTHDAY_TEAM_DISPLAY_NAME,
  jerseyForPosition,
  type TeamJersey,
} from "@/domain/team/colors";

type TeamKind = "REGULAR" | "BIRTHDAY" | "ROTATION_POOL";

type TeamBadgeProps = {
  name: string;
  color: string | null;
  /** Preferir posição quando conhecida (SessionTeam.initialQueuePosition / DrawTeam.position). */
  position?: number | null;
  /** Identidade persistida — BIRTHDAY nunca resolve por camisa/posição. */
  kind?: TeamKind | null;
  size?: "sm" | "md";
  showLabel?: boolean;
  className?: string;
};

function CakeMark({ className }: { className: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={className}
    >
      <path d="M12 8v3" />
      <path d="M12 5.5c.6 0 1 .4 1 1s-.4 1-1 1-1-.4-1-1 .4-1 1-1z" fill="currentColor" stroke="none" />
      <path d="M5 19h14v-1.5a2 2 0 0 0-2-2H7a2 2 0 0 0-2 2z" />
      <path d="M6 15.5c1-.9 2-1.4 3-1.4s2 .5 3 1.4c1-.9 2-1.4 3-1.4s2 .5 3 1.4" />
    </svg>
  );
}

function resolveJersey(props: TeamBadgeProps): TeamJersey | null {
  if (props.kind === "BIRTHDAY" || props.kind === "ROTATION_POOL") return null;
  return jerseyForPosition(props.position ?? null);
}

/** Badge circular da camisa + rótulo opcional (Branco/Azul/… / Panela). */
export function TeamBadge({
  name,
  color,
  position = null,
  kind = null,
  size = "sm",
  showLabel = true,
  className = "",
}: TeamBadgeProps) {
  const isBirthday = kind === "BIRTHDAY";
  const jersey = resolveJersey({ name, color, position, kind });
  const hex = isBirthday
    ? BIRTHDAY_TEAM_COLOR_HEX
    : (jersey?.hex ?? color ?? "#C9A227");
  const ring = isBirthday
    ? "rgba(201,162,39,0.65)"
    : (jersey?.ring ?? "rgba(255,255,255,0.35)");
  const label = isBirthday ? BIRTHDAY_TEAM_DISPLAY_NAME : (jersey?.name ?? name);
  const dim = size === "md" ? "size-4" : "size-3";
  const iconDim = size === "md" ? "size-3.5" : "size-3";

  return (
    <span
      className={`inline-flex items-center gap-2 ${isBirthday ? "text-smv-gold-bright" : ""} ${className}`}
    >
      {isBirthday ? (
        <span
          className={`inline-flex ${dim} shrink-0 items-center justify-center rounded-full bg-smv-gold/20 text-smv-gold-bright ring-1 ring-smv-gold/45`}
          aria-hidden
        >
          <CakeMark className={iconDim} />
        </span>
      ) : (
        <span
          className={`${dim} shrink-0 rounded-full`}
          style={{ backgroundColor: hex, boxShadow: `inset 0 0 0 1px ${ring}` }}
          aria-hidden
        />
      )}
      {showLabel ? <span>{label}</span> : <span className="sr-only">{label}</span>}
    </span>
  );
}
