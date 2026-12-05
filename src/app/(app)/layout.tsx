import Image from "next/image";
import Link from "next/link";
import { LogoutForm } from "@/components/logout-form";
import { requireViewer } from "@/server/auth/dal";
import { getFinancialAccessForViewer } from "@/server/modules/finance/access";
import { getNightNavMode, nightNavItem } from "@/server/modules/nav/night-mode";
import {
  restrictedDesktopNavItems,
  restrictedMobileNavItems,
  shouldUseRestrictedNav,
} from "@/domain/nav/restricted-nav";
import { getCelebrantPanelaNav } from "@/server/modules/birthday/service";
import { isRatingVotingEnabled } from "@/server/modules/ratings/queries";
import { canSuggestOrVoteRatings } from "@/domain/ratings/eligibility";
import type { NavItem } from "./app-nav";
import {
  NightAwareBottomNav,
  NightAwareSideNav,
  NightNavProvider,
} from "./night-mode-nav";

// O layout não substitui a verificação em cada página e Server Action: ele não é
// renderizado de novo a cada navegação.
export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const viewer = await requireViewer();
  const access = await getFinancialAccessForViewer(viewer);
  const paymentRestricted = shouldUseRestrictedNav(access.mode);

  const nightItem = nightNavItem(await getNightNavMode(viewer.group.id));
  const nightNav: NavItem = {
    href: nightItem.href,
    label: nightItem.label,
    icon: nightItem.href === "/live" ? "live" : "rodada",
  };

  // Mobile: Início · (Panela?) · Rodada/Ao Vivo · Histórico · Estatísticas · Mais.
  // Admin/Conta/Sair ficam no sheet "Mais". Desktop mantém a lateral completa.
  // Admin nas páginas ainda exige requireAdmin() — ocultar no UI não é a fronteira.
  // Panela: só celebrantes de draft não cancelado; página ainda exige auth server-side.
  const isAdmin = viewer.member.role === "ADMIN";
  const panelaNav = paymentRestricted
    ? null
    : await getCelebrantPanelaNav(viewer.group.id, viewer.member.id);
  const panelaItem: NavItem | null = panelaNav
    ? {
        href: panelaNav.href,
        label: "Panela",
        icon: "panela",
        attention: panelaNav.attention,
      }
    : null;
  const ratingVotingOn = await isRatingVotingEnabled(viewer.group.id);
  const showNiveis =
    !paymentRestricted &&
    ratingVotingOn &&
    (isAdmin || canSuggestOrVoteRatings(viewer.member));
  const niveisItem: NavItem = { href: "/niveis", label: "Níveis", icon: "levels" };
  const mobileItemsFull: NavItem[] = [
    { href: "/", label: "Início", icon: "home" },
    ...(panelaItem ? [panelaItem] : []),
    nightNav,
    { href: "/historico", label: "Histórico", icon: "historico" },
    { href: "/stats", label: "Estatísticas", icon: "stats" },
  ];
  const desktopItemsFull: NavItem[] = [
    { href: "/", label: "Início", icon: "home" },
    ...(panelaItem ? [panelaItem] : []),
    nightNav,
    { href: "/historico", label: "Histórico", icon: "historico" },
    { href: "/stats", label: "Estatísticas", icon: "stats" },
    ...(showNiveis ? [niveisItem] : []),
    ...(!paymentRestricted ? [{ href: "/mural", label: "Mural", icon: "mural" as const }] : []),
    { href: "/financeiro", label: "Financeiro", icon: "finance" },
    { href: "/pagamentos", label: "Pagamentos", icon: "account" },
    { href: "/account", label: "Conta", icon: "account" },
  ];

  const paymentNavItem: NavItem = {
    href: "/pagamentos",
    label: "Pagamentos",
    icon: "account",
  };
  const financeNavItem: NavItem = {
    href: "/financeiro",
    label: "Financeiro",
    icon: "finance",
  };
  const mobileItems = paymentRestricted
    ? restrictedMobileNavItems(mobileItemsFull, paymentNavItem, financeNavItem)
    : mobileItemsFull;
  const desktopItems = paymentRestricted
    ? restrictedDesktopNavItems(desktopItemsFull)
    : desktopItemsFull;

  // min-h-full (not flex-1): shell grows with content so the document scrolls.
  // flex-1 under a fixed html/body height locked the shell to the viewport and
  // blocked desktop wheel / Page Down / End on long pages like Histórico.
  const initialNight = {
    href: nightItem.href,
    label: nightItem.label,
    icon: nightNav.icon,
  } as const;

  return (
    <NightNavProvider initialNight={initialNight}>
      <div className="flex min-h-full flex-col bg-smv-navy-deep md:flex-row">
        <aside className="hidden md:sticky md:top-0 md:flex md:h-dvh md:w-60 md:shrink-0 md:flex-col md:overflow-x-hidden md:overflow-y-auto md:overscroll-y-contain md:border-r md:border-white/10 md:bg-smv-navy md:p-4">
          <Link
            href={paymentRestricted ? "/pagamentos" : "/"}
            aria-label="Início · Safadeza e Ma Vontade FC"
            className="mb-7 flex items-center justify-center px-2 py-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-smv-gold"
          >
            <Image
              src="/icons/brasaosmv.png"
              alt=""
              width={112}
              height={128}
              priority
              className="h-16 w-auto object-contain drop-shadow-[0_6px_16px_rgba(0,0,0,0.45)]"
            />
          </Link>
          {paymentRestricted ? (
            <p className="mb-3 rounded-xl bg-amber-400/15 px-3 py-2 text-xs text-amber-100 ring-1 ring-amber-300/30">
              Acesso limitado — pendência financeira.
            </p>
          ) : null}
          <NightAwareSideNav
            items={desktopItems}
            showAdmin={isAdmin && !paymentRestricted}
            initialNight={initialNight}
          />
          <div className="mt-auto border-t border-white/10 pt-4">
            <p className="truncate px-3 text-sm font-medium text-smv-cream">{viewer.user.name}</p>
            <p className="truncate px-3 text-xs text-white/50">{viewer.user.username}</p>
            <LogoutForm
              className="mt-2"
              buttonClassName="flex min-h-11 w-full items-center rounded-lg px-3 text-sm font-medium text-white/65 transition-colors hover:bg-white/8 hover:text-smv-cream focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-smv-gold"
            />
          </div>
        </aside>

        <div className="flex min-w-0 flex-1 flex-col">
          <header className="sticky top-0 z-10 border-b border-white/10 bg-smv-navy/95 pt-[env(safe-area-inset-top)] backdrop-blur md:hidden">
            <div className="flex h-14 items-center justify-between gap-3 px-4">
              <Link
                href={paymentRestricted ? "/pagamentos" : "/"}
                className="flex items-center gap-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-smv-gold"
              >
                <Image
                  src="/icons/brasaosmv.png"
                  alt=""
                  width={36}
                  height={40}
                  priority
                  className="h-8 w-auto object-contain"
                />
                <span className="text-lg font-semibold text-smv-cream">SMV</span>
              </Link>
              <span className="truncate text-sm text-white/50">{viewer.group.name}</span>
            </div>
          </header>
          <main className="mx-auto w-full max-w-5xl flex-1 px-4 pt-6 pb-[calc(5rem+env(safe-area-inset-bottom))] md:px-8 md:py-8">
            {children}
          </main>
        </div>

        <NightAwareBottomNav
          items={mobileItems}
          showAdminInMore={isAdmin && !paymentRestricted}
          showNiveisInMore={showNiveis}
          initialNight={initialNight}
        />
      </div>
    </NightNavProvider>
  );
}
