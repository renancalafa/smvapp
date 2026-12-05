"use client";

import Link from "next/link";
import { useLinkStatus } from "next/link";
import { usePathname } from "next/navigation";
import { useCallback, useRef, useState, useSyncExternalStore } from "react";
import {
  ADMIN_SUBNAV,
  isAdminSectionPath,
  isAdminSubnavActive,
} from "@/domain/nav/admin-subnav";
import { isMaisNavActive, isNavHrefActive } from "@/domain/nav/mobile-active";
import { MobileMoreSheet } from "./mobile-more-sheet";

export { isMaisNavActive, isNavHrefActive } from "@/domain/nav/mobile-active";

export type NavIcon =
  | "home"
  | "panela"
  | "live"
  | "rodada"
  | "historico"
  | "stats"
  | "levels"
  | "admin"
  | "account"
  | "finance"
  | "mural"
  | "more";
export type NavItem = {
  href: string;
  label: string;
  icon: NavIcon;
  /** Use gold attention styling for an open celebrant selection window. */
  attention?: boolean;
};

const ICON_PATHS: Record<NavIcon, string> = {
  home: "M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6h-6v6H4a1 1 0 0 1-1-1z",
  // Cake (birthday) — single path composite for stroke icons.
  panela:
    "M12 7v2m0-5.2a.8.8 0 1 1 0 1.6.8.8 0 0 1 0-1.6zM5 20h14v-1.5a2 2 0 0 0-2-2H7a2 2 0 0 0-2 2zm1.2-3.5c1-.9 2-1.4 2.9-1.4s2 .5 2.9 1.4c.9-.9 1.9-1.4 2.9-1.4s1.9.5 2.9 1.4M7 12.5V11a2 2 0 0 1 2-2h6a2 2 0 0 1 2 2v1.5",
  live: "M12 12a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3zm-5.3-1.5a5.3 5.3 0 0 1 10.6 0m-13.2 0a8.2 8.2 0 0 1 16.4 0",
  rodada: "M8 21h8M12 17v4M7 4h10l1 5H6zm1 5v3a4 4 0 0 0 8 0V9",
  historico: "M4 5h16M4 12h16M4 19h10",
  stats: "M4 19V9m5 10V5m5 14v-6m5 6V3",
  levels: "M12 3l2.2 4.5 5 .7-3.6 3.5.9 5.1L12 14.8 7.5 16.8l.9-5.1L4.8 8.2l5-.7z",
  admin: "M12 3 4 6v6c0 4.5 3.4 8.3 8 9 4.6-.7 8-4.5 8-9V6zm0 6v4m0 3h.01",
  account: "M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zm-8 9a8 8 0 0 1 16 0",
  finance: "M12 3v18M7 8h8a3 3 0 0 1 0 6H9a3 3 0 0 0 0 6h8",
  // Speech bubble — mural das lamentações.
  mural: "M4 5a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H9l-4 4v-4H6a2 2 0 0 1-2-2z",
  more: "M5 12h.01M12 12h.01M19 12h.01",
};

export function Icon({ name, className = "size-6 shrink-0" }: { name: NavIcon; className?: string }) {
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
      <path d={ICON_PATHS[name]} />
    </svg>
  );
}

/**
 * usePathname() can disagree with the SSR markup on the first client paint
 * (soft-nav restore, trailing-slash, etc.), which marked active Link className /
 * aria-current differently and triggered a hydration mismatch at BottomNav.
 * Gate active styles until after mount so server HTML and the hydrated tree match;
 * client navigations still update via usePathname once mounted.
 */
function useHydratedPathname(): string | null {
  const pathname = usePathname();
  const hydrated = useSyncExternalStore(
    () => () => {},
    () => true,
    () => false,
  );
  return hydrated ? pathname : null;
}

/** Prefetch high-traffic destinations; skip admin trees and heavier secondary pages. */
export function navLinkPrefetch(href: string): boolean | undefined {
  if (href.startsWith("/admin")) return false;
  if (
    href === "/" ||
    href === "/historico" ||
    href === "/rodada" ||
    href === "/live" ||
    href === "/stats"
  ) {
    return undefined;
  }
  return false;
}

/**
 * Pending chrome for a Link descendant (`useLinkStatus`).
 * Highlights the destination without changing layout size.
 */
function NavPendingChrome({ compact = false }: { compact?: boolean }) {
  const { pending } = useLinkStatus();
  if (!pending) return null;
  return (
    <>
      <span
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 rounded-[inherit] bg-smv-gold/25 ring-1 ring-inset ring-smv-gold/50 motion-reduce:bg-smv-gold/15 motion-reduce:ring-smv-gold/35"
      />
      <span
        aria-hidden="true"
        className={`pointer-events-none absolute ${
          compact ? "right-1 top-1 size-1.5" : "right-1.5 top-1.5 size-2"
        } rounded-full bg-smv-gold-bright shadow-[0_0_0_2px_rgba(11,31,51,0.9)] motion-safe:animate-pulse motion-reduce:animate-none`}
      />
      <span className="sr-only">Carregando…</span>
    </>
  );
}

/** Text/icon turn gold while the linked route is pending. */
function NavPendingTone({
  children,
  className = "relative",
}: {
  children: React.ReactNode;
  className?: string;
}) {
  const { pending } = useLinkStatus();
  return (
    <span className={`${className}${pending ? " text-smv-gold-bright" : ""}`}>{children}</span>
  );
}

/** Barra inferior fixa (5 itens), só no celular. */
export function BottomNav({
  items,
  showAdminInMore,
  showNiveisInMore = false,
}: {
  /** Início, Rodada/Ao Vivo, Histórico, Estatísticas — Mais é local. */
  items: NavItem[];
  showAdminInMore: boolean;
  showNiveisInMore?: boolean;
}) {
  const pathname = useHydratedPathname();
  const [moreOpen, setMoreOpen] = useState(false);
  const moreButtonRef = useRef<HTMLButtonElement>(null);
  const closeMore = useCallback(() => setMoreOpen(false), []);
  const panela = items.find((item) => item.icon === "panela");
  const primaryItems = items.filter((item) => item.icon !== "panela");

  return (
    <div className="fixed inset-x-0 bottom-0 z-40 flex max-h-[calc(100dvh-env(safe-area-inset-top)-0.5rem)] flex-col md:hidden">
      <MobileMoreSheet
        open={moreOpen}
        onClose={closeMore}
        panela={panela}
        showAdmin={showAdminInMore}
        showNiveis={showNiveisInMore}
        returnFocusRef={moreButtonRef}
      />
      <nav
        aria-label="Navegação principal"
        className="shrink-0 border-t border-white/10 bg-smv-navy/95 pb-[env(safe-area-inset-bottom)] backdrop-blur"
      >
        <ul
          className={
            // +1 for the local "Mais" slot.
            primaryItems.length <= 1
              ? "grid grid-cols-2"
              : primaryItems.length === 2
                ? "grid grid-cols-3"
                : primaryItems.length === 3
                  ? "grid grid-cols-4"
                  : primaryItems.length === 4
                    ? "grid grid-cols-5"
                    : "grid grid-cols-6"
          }
        >
          {primaryItems.map((item) => {
            const active = pathname !== null && isNavHrefActive(pathname, item.href);
            const attention = Boolean(item.attention) && !active;
            return (
              <li key={item.href} className="min-w-0">
                <Link
                  href={item.href}
                  prefetch={navLinkPrefetch(item.href)}
                  onClick={closeMore}
                  {...(active ? { "aria-current": "page" as const } : {})}
                  aria-label={attention ? `${item.label} — ação pendente` : undefined}
                  className={`relative flex min-h-16 flex-col items-center justify-center gap-0.5 px-0.5 text-center text-[10px] font-medium leading-tight focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-smv-gold focus-visible:ring-inset sm:text-xs ${
                    active
                      ? "text-smv-gold-bright"
                      : attention
                        ? "smv-panela-nav-attention rounded-lg"
                        : "text-white/55 active:text-smv-cream"
                  }`}
                >
                  <NavPendingChrome compact />
                  <NavPendingTone className="relative flex flex-col items-center gap-0.5">
                    <span className="relative inline-flex">
                      <Icon name={item.icon} className="size-5 shrink-0 sm:size-6" />
                      {attention ? (
                        <span
                          className="absolute -right-0.5 -top-0.5 size-2 rounded-full bg-smv-gold-bright ring-2 ring-smv-navy"
                          aria-hidden="true"
                        />
                      ) : null}
                    </span>
                    <span className="max-w-full truncate">{item.label}</span>
                  </NavPendingTone>
                </Link>
              </li>
            );
          })}
          <li className="min-w-0">
            <button
              ref={moreButtonRef}
              type="button"
              aria-haspopup="dialog"
              aria-expanded={moreOpen}
              onClick={() => setMoreOpen((value) => !value)}
              className={`flex min-h-16 w-full flex-col items-center justify-center gap-0.5 px-0.5 text-center text-[10px] font-medium leading-tight focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-smv-gold focus-visible:ring-inset sm:text-xs ${
                pathname !== null &&
                (moreOpen || isMaisNavActive(pathname) || (panela && isNavHrefActive(pathname, panela.href)))
                  ? "text-smv-gold-bright"
                  : "text-white/55 active:text-smv-cream"
              }`}
            >
              <Icon name="more" className="size-5 shrink-0 sm:size-6" />
              <span className="max-w-full truncate">Mais</span>
            </button>
          </li>
        </ul>
      </nav>
    </div>
  );
}

function AdminSideNavGroup({
  pathname,
  sectionActive,
}: {
  pathname: string | null;
  sectionActive: boolean;
}) {
  // Remount via key when entering/leaving admin routes so initial open tracks the section
  // without setState-in-effect (stays expanded on admin child routes).
  const [open, setOpen] = useState(sectionActive);

  return (
    <li>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className={`flex min-h-11 w-full items-center gap-3 rounded-lg px-3 text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-smv-gold ${
          sectionActive
            ? "bg-smv-gold/10 text-smv-gold-bright"
            : "text-white/65 hover:bg-white/8 hover:text-smv-cream"
        }`}
      >
        <Icon name="admin" />
        <span className="flex-1 text-left">Admin</span>
        <span className={`text-xs transition ${open ? "rotate-90" : ""}`} aria-hidden="true">
          ›
        </span>
      </button>
      {open ? (
        <ul className="mt-1 flex flex-col gap-0.5 border-l border-white/10 py-0.5 pl-2 ml-5">
          {ADMIN_SUBNAV.map((item) => {
            const active = pathname !== null && isAdminSubnavActive(pathname, item.href);
            return (
              <li key={item.href}>
                <Link
                  href={item.href}
                  prefetch={false}
                  {...(active ? { "aria-current": "page" as const } : {})}
                  className={`relative flex min-h-10 items-center rounded-lg px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-smv-gold ${
                    active
                      ? "bg-smv-gold/15 font-medium text-smv-gold-bright ring-1 ring-smv-gold/35"
                      : "font-normal text-white/55 hover:bg-white/8 hover:text-smv-cream"
                  }`}
                >
                  <NavPendingChrome compact />
                  <NavPendingTone>{item.label}</NavPendingTone>
                </Link>
              </li>
            );
          })}
        </ul>
      ) : null}
    </li>
  );
}

function SideNavLink({ item, pathname }: { item: NavItem; pathname: string | null }) {
  const active = pathname !== null && isNavHrefActive(pathname, item.href);
  const attention = Boolean(item.attention);
  return (
    <li>
      <Link
        href={item.href}
        prefetch={navLinkPrefetch(item.href)}
        {...(active ? { "aria-current": "page" as const } : {})}
        aria-label={attention ? `${item.label} — seleção aberta` : undefined}
        className={`relative flex min-h-11 items-center gap-3 rounded-lg px-3 text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-smv-gold ${
          attention
            ? "smv-panela-nav-attention"
            : active
              ? "bg-smv-gold/15 text-smv-gold-bright ring-1 ring-smv-gold/35"
              : "text-white/65 hover:bg-white/8 hover:text-smv-cream"
        }`}
      >
        <NavPendingChrome />
        <NavPendingTone>
          <span className="inline-flex items-center gap-3">
            <span className="relative">
              <Icon name={item.icon} />
              {attention ? (
                <span
                  className="absolute -right-0.5 -top-0.5 size-2 rounded-full bg-smv-gold-bright ring-2 ring-smv-navy"
                  aria-hidden="true"
                />
              ) : null}
            </span>
            {item.label}
          </span>
        </NavPendingTone>
      </Link>
    </li>
  );
}

/** Lista lateral, só no desktop. */
export function SideNav({
  items,
  showAdmin = false,
}: {
  items: NavItem[];
  /** Submenu Admin (só ADMIN), entre Estatísticas e Conta. */
  showAdmin?: boolean;
}) {
  const pathname = useHydratedPathname();
  const account = items.find((item) => item.href === "/account");
  const primary = items.filter((item) => item.href !== "/account");
  return (
    <nav aria-label="Navegação principal">
      <ul className="flex flex-col gap-1">
        {primary.map((item) => (
          <SideNavLink key={item.href} item={item} pathname={pathname} />
        ))}
        {showAdmin ? (
          <AdminSideNavGroup
            key={pathname !== null && isAdminSectionPath(pathname) ? "admin-in" : "admin-out"}
            pathname={pathname}
            sectionActive={pathname !== null && isAdminSectionPath(pathname)}
          />
        ) : null}
        {account ? <SideNavLink item={account} pathname={pathname} /> : null}
      </ul>
    </nav>
  );
}
