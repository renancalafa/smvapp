"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useId, useRef, useState, type RefObject } from "react";
import { LogoutForm } from "@/components/logout-form";
import { isNavHrefActive } from "@/domain/nav/mobile-active";
import type { NavItem } from "./app-nav";
import {
  ADMIN_SUBNAV,
  isAdminSectionPath,
  isAdminSubnavActive,
} from "@/domain/nav/admin-subnav";

const FOCUSABLE =
  'a[href], button:not([disabled]), textarea, input, select, [tabindex]:not([tabindex="-1"])';

function AdminMoreGroup({
  pathname,
  sectionActive,
  itemClass,
  onNavigate,
}: {
  pathname: string;
  sectionActive: boolean;
  itemClass: string;
  onNavigate: () => void;
}) {
  // Remount via key when entering/leaving admin routes so the group starts expanded on admin pages.
  const [adminOpen, setAdminOpen] = useState(sectionActive);

  return (
    <li>
      <button
        type="button"
        aria-expanded={adminOpen}
        onClick={() => setAdminOpen((value) => !value)}
        className={`${itemClass} justify-between ${
          sectionActive ? "bg-smv-gold/10 text-smv-gold-bright" : ""
        }`}
      >
        <span>Admin</span>
        <span className={`text-xs transition ${adminOpen ? "rotate-90" : ""}`} aria-hidden="true">
          ›
        </span>
      </button>
      {adminOpen ? (
        <ul className="mt-1 flex flex-col gap-0.5 border-l border-white/10 py-0.5 pl-2 ml-3">
          {ADMIN_SUBNAV.map((item) => {
            const active = isAdminSubnavActive(pathname, item.href);
            return (
              <li key={item.href}>
                <Link
                  href={item.href}
                  prefetch={false}
                  onClick={onNavigate}
                  {...(active ? { "aria-current": "page" as const } : {})}
                  className={`flex min-h-11 w-full items-center rounded-xl px-3 text-sm transition-colors hover:bg-white/8 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-smv-gold ${
                    active
                      ? "bg-smv-gold/15 font-medium text-smv-gold-bright"
                      : "font-normal text-white/70"
                  }`}
                >
                  {item.label}
                </Link>
              </li>
            );
          })}
        </ul>
      ) : null}
    </li>
  );
}

export function MobileMoreSheet({
  open,
  onClose,
  panela,
  showAdmin,
  showNiveis = false,
  returnFocusRef,
}: {
  open: boolean;
  onClose: () => void;
  panela?: NavItem;
  showAdmin: boolean;
  showNiveis?: boolean;
  returnFocusRef: RefObject<HTMLButtonElement | null>;
}) {
  const titleId = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  const pathname = usePathname();
  const adminSectionActive = isAdminSectionPath(pathname);

  useEffect(() => {
    if (!open) return;

    const desktop = window.matchMedia("(min-width: 48rem)");
    if (desktop.matches) {
      onClose();
      return;
    }
    const closeOnDesktop = (event: MediaQueryListEvent) => {
      if (event.matches) onClose();
    };
    desktop.addEventListener("change", closeOnDesktop);

    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    const panel = panelRef.current;
    const focusables = () =>
      panel ? ([...panel.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => !el.hasAttribute("disabled"))) : [];

    const first = focusables()[0];
    first?.focus();

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
        return;
      }
      if (event.key !== "Tab" || !panel) return;
      const items = focusables();
      if (items.length === 0) return;
      const firstEl = items[0]!;
      const lastEl = items[items.length - 1]!;
      if (event.shiftKey && document.activeElement === firstEl) {
        event.preventDefault();
        lastEl.focus();
      } else if (!event.shiftKey && document.activeElement === lastEl) {
        event.preventDefault();
        firstEl.focus();
      }
    };

    const returnFocusNode = returnFocusRef.current;
    let unlocked = false;
    const unlock = () => {
      if (unlocked) return;
      unlocked = true;
      document.body.style.overflow = previousOverflow;
    };

    document.addEventListener("keydown", onKeyDown);
    return () => {
      unlock();
      desktop.removeEventListener("change", closeOnDesktop);
      document.removeEventListener("keydown", onKeyDown);
      returnFocusNode?.focus();
    };
  }, [open, onClose, returnFocusRef]);

  if (!open) return null;

  const itemClass =
    "flex min-h-12 w-full items-center rounded-xl px-4 text-sm font-medium text-smv-cream transition-colors hover:bg-white/8 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-smv-gold";

  return (
    <>
      <button
        type="button"
        aria-label="Fechar menu"
        tabIndex={-1}
        className="fixed inset-0 -z-10 bg-black/55"
        onClick={onClose}
      />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="relative mb-2 ml-[max(0.75rem,env(safe-area-inset-left))] mr-[max(0.75rem,env(safe-area-inset-right))] flex min-h-0 flex-col overflow-hidden rounded-2xl border border-white/10 bg-smv-navy-card shadow-2xl shadow-black/50 ring-1 ring-white/5"
      >
        <div className="relative shrink-0 border-b border-white/10 py-3 pl-4 pr-12">
          <p id={titleId} className="text-sm font-semibold text-smv-cream">
            Mais
          </p>
          <button
            type="button"
            aria-label="Fechar menu"
            className="absolute inset-y-0 right-0 grid min-w-11 place-items-center rounded-lg text-xl text-white/70 hover:bg-white/8 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-smv-gold"
            onClick={onClose}
          >
            <span aria-hidden="true">×</span>
          </button>
        </div>
        <ul className="min-h-0 space-y-1 overflow-x-hidden overflow-y-auto overscroll-y-contain p-2">
          {panela ? (
            <li>
              <Link
                href={panela.href}
                prefetch={false}
                className={panela.attention ? `${itemClass} smv-panela-nav-attention` : itemClass}
                onClick={onClose}
                aria-current={isNavHrefActive(pathname, panela.href) ? "page" : undefined}
                aria-label={panela.attention ? "Panela — seleção aberta" : undefined}
              >
                {panela.label}
              </Link>
            </li>
          ) : null}
          {showAdmin ? (
            <AdminMoreGroup
              key={adminSectionActive ? "admin-in" : "admin-out"}
              pathname={pathname}
              sectionActive={adminSectionActive}
              itemClass={itemClass}
              onNavigate={onClose}
            />
          ) : null}
          {showNiveis ? (
            <li>
              <Link
                href="/niveis"
                prefetch={false}
                className={itemClass}
                onClick={onClose}
                {...(pathname === "/niveis" || pathname.startsWith("/niveis/")
                  ? { "aria-current": "page" as const }
                  : {})}
              >
                Níveis dos jogadores
              </Link>
            </li>
          ) : null}
          <li>
            <Link
              href="/mural"
              prefetch={false}
              className={itemClass}
              onClick={onClose}
              {...(pathname === "/mural" || pathname.startsWith("/mural/")
                ? { "aria-current": "page" as const }
                : {})}
            >
              Mural
            </Link>
          </li>
          <li>
            <Link href="/financeiro" prefetch={false} className={itemClass} onClick={onClose}>
              Financeiro
            </Link>
          </li>
          <li>
            <Link href="/pagamentos" prefetch={false} className={itemClass} onClick={onClose}>
              Pagamentos
            </Link>
          </li>
          <li>
            <Link href="/account" prefetch={false} className={itemClass} onClick={onClose}>
              Conta
            </Link>
          </li>
          <li>
            <LogoutForm
              className="w-full"
              buttonClassName={`${itemClass} text-left text-red-200 hover:bg-red-500/10`}
            >
              Sair
            </LogoutForm>
          </li>
        </ul>
      </div>
    </>
  );
}
