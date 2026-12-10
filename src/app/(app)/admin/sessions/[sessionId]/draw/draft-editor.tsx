"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { editDraftAction, openDrawVotingAction, type DrawActionState } from "@/server/modules/draws/actions";
import type { DrawView } from "@/server/modules/draws/queries";

type Selection = { optionId: string; teamId: string; memberId: string };

export function DraftEditor({ draw, sessionId }: { draw: DrawView; sessionId: string }) {
  const router = useRouter();
  const [selection, setSelection] = useState<Selection | null>(null);
  const [message, setMessage] = useState<DrawActionState>();
  const [pending, start] = useTransition();
  const busy = useRef(false);
  const [retry, setRetry] = useState<(() => Promise<DrawActionState>) | null>(null);
  const drag = useRef<Selection | null>(null);
  const touchStart = useRef<{ x: number; y: number } | null>(null);
  const touchScroll = useRef<number | undefined>(undefined);
  const pointerY = useRef(0);
  useEffect(() => () => window.clearInterval(touchScroll.current), []);
  const revision = draw.revision ?? 0;
  const belowMinimum = draw.optionDistance !== null && draw.optionDistance < draw.minOptionDifference;

  function run(command: () => Promise<DrawActionState>, canRetry = false) {
    if (busy.current) return;
    setRetry(null);
    busy.current = true;
    start(async () => {
      try {
        const result = await command();
        setMessage(result);
        if (result?.status === "done") router.refresh();
      } catch {
        if (canRetry) setRetry(() => command);
        setMessage({ status: "error", error: "Não foi possível salvar. Atualize a página e tente novamente." });
      } finally {
        busy.current = false;
      }
    });
  }

  function edit(kind: "swap" | "undo" | "restore", optionId: string, first = "", second = "") {
    const data = new FormData();
    Object.entries({ optionId, first, second, kind, revision: String(revision), drawId: draw.id,
      operationId: crypto.randomUUID() }).forEach(([key, value]) => data.set(key, value));
    setSelection(null);
    run(() => editDraftAction(sessionId, data), true);
  }

  function drop(target: Selection) {
    const from = drag.current ?? selection;
    drag.current = null;
    if (from && from.optionId === target.optionId && from.teamId !== target.teamId) {
      edit("swap", target.optionId, from.memberId, target.memberId);
    } else {
      setSelection(null);
    }
  }

  return (
    <section className="grid min-w-0 gap-4" aria-busy={pending}
      onKeyDown={(event) => { if (event.key === "Escape") setSelection(null); }}>
      <p className="text-sm text-smv-cream/80">
        Arraste entre times da mesma opção ou selecione dois jogadores. No celular, use a alça para arrastar.
      </p>
      <div className="grid min-w-0 gap-4 lg:grid-cols-2">
        {draw.options.map((option) => (
          <article key={option.id} className="min-w-0 rounded-xl bg-black/30 p-3 ring-1 ring-white/15">
            <h3>Opção {option.label}</h3>
            <p className="text-sm">Diferença de força: {option.balanceScore?.toFixed(1) ?? "—"}</p>
            <div className="mt-3 grid min-w-0 gap-3 sm:grid-cols-2">
              {option.teams.map((team) => {
                const locked = team.kind !== "REGULAR";
                return (
                  <div key={team.id} className="min-w-0 rounded-lg border-l-4 bg-black/25 p-2" style={{ borderLeftColor: team.color ?? "#d4ad62" }}>
                    <h4>{team.name}</h4>
                    <p className="text-xs">Força {team.strengthTotal?.toFixed(1) ?? "—"}
                      {team.structuralVacancies ? ` · ${team.structuralVacancies} vaga(s) para empréstimo` : ""}
                      {locked ? " · Composição protegida" : ""}</p>
                    <ul className="mt-2 space-y-1">
                      {team.players.map((player) => {
                        const target = { optionId: option.id, teamId: team.id, memberId: player.memberId };
                        const eligible = selection?.optionId === option.id && selection.teamId !== team.id && !locked;
                        const selected = selection?.optionId === option.id && selection.memberId === player.memberId;
                        return (
                          <li key={player.memberId} className="flex min-w-0 gap-1">
                            <button type="button" disabled={locked || pending} aria-pressed={selected}
                              data-option={option.id} data-team={team.id} data-player={player.memberId}
                              draggable={!locked && !pending}
                              onDragStart={(event) => {
                                drag.current = target;
                                event.dataTransfer.setData("text/plain", player.memberId);
                                event.dataTransfer.effectAllowed = "move";
                                setSelection(target);
                              }}
                              onDragOver={(event) => { if (eligible) event.preventDefault(); }}
                              onDrop={(event) => { event.preventDefault(); if (eligible) drop(target); }}
                              onDragEnd={() => { drag.current = null; setSelection(null); }}
                              onClick={() => {
                                if (eligible) drop(target);
                                else setSelection(selected ? null : target);
                              }}
                              className={`min-h-10 min-w-0 flex-1 break-words rounded px-2 py-1 text-left text-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-amber-300 ${eligible || selected ? "bg-amber-300/25 ring-1 ring-amber-300" : "bg-white/5"}`}>
                              {player.name} {player.strength !== null && <span className="whitespace-nowrap text-amber-200">{player.strength} ★</span>}
                            </button>
                            {!locked && <button type="button" disabled={pending} aria-label={`Arrastar ${player.name}`} tabIndex={-1}
                              className="min-w-8 touch-none rounded bg-white/10 [@media(pointer:fine)]:hidden"
                              onPointerDown={(event) => {
                                if (event.pointerType !== "touch") return;
                                event.currentTarget.setPointerCapture(event.pointerId);
                                touchStart.current = { x: event.clientX, y: event.clientY };
                                pointerY.current = event.clientY;
                                window.clearInterval(touchScroll.current);
                                touchScroll.current = window.setInterval(() => {
                                  if (pointerY.current < 72) window.scrollBy(0, -14);
                                  if (pointerY.current > window.innerHeight - 96) window.scrollBy(0, 14);
                                }, 32);
                                drag.current = target;
                                setSelection(target);
                              }}
                              onPointerMove={(event) => { if (touchStart.current) pointerY.current = event.clientY; }}
                              onPointerCancel={() => {
                                window.clearInterval(touchScroll.current);
                                touchStart.current = null; drag.current = null; setSelection(null);
                              }}
                              onPointerUp={(event) => {
                                window.clearInterval(touchScroll.current);
                                const startPoint = touchStart.current;
                                touchStart.current = null;
                                const node = document.elementFromPoint(event.clientX, event.clientY)
                                  ?.closest<HTMLButtonElement>("button[data-player]");
                                if (startPoint && Math.hypot(event.clientX - startPoint.x, event.clientY - startPoint.y) >= 12 &&
                                    node && !node.disabled && node.dataset.option && node.dataset.team && node.dataset.player) {
                                  drop({ optionId: node.dataset.option, teamId: node.dataset.team, memberId: node.dataset.player });
                                } else { drag.current = null; setSelection(null); }
                              }}>↕</button>}
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                );
              })}
            </div>
            <div className="mt-3 flex flex-wrap gap-3 text-sm text-amber-200">
              <button type="button" disabled={pending} onClick={() => edit("undo", option.id)}>Desfazer última troca</button>
              <button type="button" disabled={pending} onClick={() => {
                if (window.confirm("Restaurar a composição original desta opção?")) edit("restore", option.id);
              }}>Restaurar sorteio original</button>
            </div>
          </article>
        ))}
      </div>
      <p role="status">{pending ? "Salvando…" : message?.status === "done" ? message.message : ""}</p>
      {message?.status === "error" && <p role="alert" className="text-red-200">{message.error}</p>}
      {message?.status === "error" && retry && <button type="button" disabled={pending}
        onClick={() => run(retry, true)}
        className="justify-self-start text-amber-200">Tentar salvar novamente</button>}
      {draw.optionDistance === 0 && <p role="alert">As opções têm a mesma composição. Faça uma troca para continuar.</p>}
      <button type="button" disabled={pending || draw.optionDistance === 0}
        className="justify-self-start rounded-lg bg-amber-300 px-4 py-2 font-semibold text-black disabled:opacity-50"
        onClick={() => {
          if (belowMinimum && !window.confirm("A diferença está abaixo do mínimo. Iniciar votação mesmo assim?")) return;
          run(() => openDrawVotingAction(sessionId, draw.id, belowMinimum ? revision : undefined));
        }}>{draw.options.length === 1 ? "Confirmar times oficiais" : "Iniciar votação"}</button>
    </section>
  );
}
