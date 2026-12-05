"use client";

import {
  createContext,
  useContext,
  useEffect,
  useState,
  startTransition,
  type ReactNode,
} from "react";
import { usePathname } from "next/navigation";
import { BottomNav, SideNav, type NavIcon, type NavItem } from "./app-nav";

export type NightSlot = {
  href: "/rodada" | "/live";
  label: "Rodada" | "Ao Vivo";
  icon: NavIcon;
};

const NightNavContext = createContext<NightSlot | null>(null);

function withNightSlot(items: NavItem[], night: NightSlot): NavItem[] {
  return items.map((item) =>
    item.href === "/rodada" || item.href === "/live"
      ? { href: night.href, label: night.label, icon: night.icon }
      : item,
  );
}

let nightSlotInflight: Promise<NightSlot | null> | null = null;

async function fetchNightSlot(): Promise<NightSlot | null> {
  if (nightSlotInflight) return nightSlotInflight;
  nightSlotInflight = (async () => {
    try {
      const response = await fetch("/api/night-nav", {
        method: "GET",
        cache: "no-store",
        credentials: "same-origin",
      });
      if (!response.ok) return null;
      const data = (await response.json()) as { href?: string; label?: string };
      if (data.href !== "/live" && data.href !== "/rodada") return null;
      if (data.label !== "Ao Vivo" && data.label !== "Rodada") return null;
      return {
        href: data.href,
        label: data.label,
        icon: data.href === "/live" ? "live" : "rodada",
      };
    } catch {
      return null;
    } finally {
      nightSlotInflight = null;
    }
  })();
  return nightSlotInflight;
}

/**
 * Single live Rodada/Ao Vivo subscription for the whole app chrome.
 * Side + bottom navs read the same slot — one /api/night-nav per pathname/focus.
 */
function useLiveNightSlot(initial: NightSlot): NightSlot {
  const pathname = usePathname();
  const [night, setNight] = useState({ initialHref: initial.href, slot: initial });
  const initialHref = initial.href;

  useEffect(() => {
    let cancelled = false;
    const apply = (next: NightSlot | null) => {
      if (cancelled || !next) return;
      startTransition(() => {
        setNight({ initialHref, slot: next });
      });
    };

    void fetchNightSlot().then(apply);

    const onFocus = () => {
      if (document.visibilityState === "hidden") return;
      void fetchNightSlot().then(apply);
    };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onFocus);
    return () => {
      cancelled = true;
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onFocus);
    };
  }, [pathname, initialHref]);

  return night.initialHref === initialHref ? night.slot : initial;
}

export function NightNavProvider({
  initialNight,
  children,
}: {
  initialNight: NightSlot;
  children: ReactNode;
}) {
  const night = useLiveNightSlot(initialNight);
  return <NightNavContext.Provider value={night}>{children}</NightNavContext.Provider>;
}

function useSharedNightSlot(fallback: NightSlot): NightSlot {
  return useContext(NightNavContext) ?? fallback;
}

export function NightAwareBottomNav({
  items,
  initialNight,
  showAdminInMore,
  showNiveisInMore = false,
}: {
  items: NavItem[];
  initialNight: NightSlot;
  showAdminInMore: boolean;
  showNiveisInMore?: boolean;
}) {
  const night = useSharedNightSlot(initialNight);
  return (
    <BottomNav
      items={withNightSlot(items, night)}
      showAdminInMore={showAdminInMore}
      showNiveisInMore={showNiveisInMore}
    />
  );
}

export function NightAwareSideNav({
  items,
  initialNight,
  showAdmin = false,
}: {
  items: NavItem[];
  initialNight: NightSlot;
  showAdmin?: boolean;
}) {
  const night = useSharedNightSlot(initialNight);
  return <SideNav items={withNightSlot(items, night)} showAdmin={showAdmin} />;
}
