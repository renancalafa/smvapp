import Link from "next/link";
import { darkLinkCard, darkMuted } from "@/lib/ui/dark-surfaces";

export function OperateMatchesLink({ sessionId }: { sessionId: string }) {
  return (
    <Link
      href={`/admin/sessions/${sessionId}/live`}
      className={`${darkLinkCard} w-full ring-1 ring-smv-gold/30 hover:bg-smv-navy-mid`}
    >
      <span className="flex min-w-0 items-center gap-3">
        <span className="grid size-10 shrink-0 place-items-center rounded-lg bg-smv-gold/15 text-smv-gold-bright">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" className="size-5" aria-hidden="true">
            <circle cx="12" cy="13" r="7" />
            <path d="M10 2h4m-2 4V2m5 6 2-2m-7 3v4l2 2" />
          </svg>
        </span>
        <span className="min-w-0">
          <span className="block font-medium text-white">Operar partidas</span>
          <span className={`block ${darkMuted}`}>Cronômetro, placar e Rei da Mesa desta sessão.</span>
        </span>
      </span>
      <span aria-hidden="true" className="shrink-0 text-2xl text-smv-gold-bright">›</span>
    </Link>
  );
}
