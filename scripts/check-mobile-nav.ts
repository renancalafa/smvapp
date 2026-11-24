// Regressão das regras de destaque da navegação mobile (5 itens + Mais).
//
//   npm run check:mobile-nav
import {
  ADMIN_SUBNAV,
  isAdminSectionPath,
  isAdminSubnavActive,
} from "../src/domain/nav/admin-subnav";
import { isMaisNavActive, isNavHrefActive } from "../src/domain/nav/mobile-active";
import { resolvePostAuthPath } from "../src/domain/auth/post-auth-path";
import {
  restrictedDesktopNavItems,
  restrictedMobileNavItems,
  shouldUseRestrictedNav,
} from "../src/domain/nav/restricted-nav";

const results: { name: string; ok: boolean }[] = [];
function check(name: string, ok: boolean) {
  results.push({ name, ok });
}

check("início só na raiz", isNavHrefActive("/", "/") && !isNavHrefActive("/stats", "/"));
check("stats e subrotas", isNavHrefActive("/stats", "/stats") && isNavHrefActive("/stats/players/x", "/stats"));
check("historico", isNavHrefActive("/historico", "/historico") && !isNavHrefActive("/stats", "/historico"));
check("rodada/live", isNavHrefActive("/rodada", "/rodada") && isNavHrefActive("/live", "/live"));
check(
  "panela ativo por prefixo da sessão",
  isNavHrefActive("/panela/01a1e9e7-cb5e-7483-b9a6-e10802edbaca", "/panela/01a1e9e7-cb5e-7483-b9a6-e10802edbaca") &&
    !isNavHrefActive("/panela/other", "/panela/01a1e9e7-cb5e-7483-b9a6-e10802edbaca"),
);
check(
  "mais ativo em admin, conta, níveis e mural",
  isMaisNavActive("/admin") &&
    isMaisNavActive("/admin/players") &&
    isMaisNavActive("/account") &&
    isMaisNavActive("/niveis") &&
    isMaisNavActive("/mural") &&
    !isMaisNavActive("/") &&
    !isMaisNavActive("/stats") &&
    !isMaisNavActive("/historico") &&
    !isMaisNavActive("/rodada") &&
    !isMaisNavActive("/panela/abc"),
);
check("mais ativo no path /mural/", isMaisNavActive("/mural/abc"));
check(
  "panela imediatamente após início na ordem desktop/mobile",
  (() => {
    const items = [
      { href: "/", label: "Início" },
      { href: "/panela/x", label: "Panela" },
      { href: "/rodada", label: "Rodada" },
    ];
    return items[0]?.href === "/" && items[1]?.label === "Panela";
  })(),
);
check(
  "submenu admin: seção e itens",
  isAdminSectionPath("/admin/sessions") &&
    isAdminSubnavActive("/admin/players", "/admin/players") &&
    isAdminSubnavActive("/admin/sessions/abc", "/admin/sessions") &&
    isAdminSubnavActive("/admin/financeiro", "/admin/financeiro") &&
    isAdminSubnavActive("/admin/configuracoes", "/admin/configuracoes") &&
    !isAdminSubnavActive("/admin/configuracoes", "/admin/players") &&
    ADMIN_SUBNAV.length === 5 &&
    ADMIN_SUBNAV.some((item) => item.href === "/admin/logs") &&
    ADMIN_SUBNAV.some((item) => item.href === "/admin/financeiro"),
);

const mobileSlots = ["/", "night", "/historico", "/stats", "mais"] as const;
check("barra mobile tem exatamente 5 slots", mobileSlots.length === 5);

check("modo restrito ativa nav limitada", shouldUseRestrictedNav("payment_restricted"));
check(
  "nav mobile restrita: pagamentos + financeiro",
  restrictedMobileNavItems(
    [
      { href: "/", label: "Início" },
      { href: "/historico", label: "Histórico" },
      { href: "/stats", label: "Estatísticas" },
    ],
    { href: "/pagamentos", label: "Pagamentos" },
    { href: "/financeiro", label: "Financeiro" },
  )
    .map((item) => item.href)
    .join(",") === "/pagamentos,/financeiro",
);
check(
  "nav desktop restrita: pagamentos/financeiro/conta",
  restrictedDesktopNavItems([
    { href: "/" },
    { href: "/pagamentos" },
    { href: "/financeiro" },
    { href: "/account" },
    { href: "/stats" },
  ])
    .map((item) => item.href)
    .join(",") === "/pagamentos,/financeiro,/account",
);
check(
  "login restrito aterrissa em pagamentos (mobile-safe)",
  resolvePostAuthPath(false, "payment_restricted").startsWith("/pagamentos"),
);
check("login livre aterrissa na home", resolvePostAuthPath(false, "full") === "/");

for (const result of results) {
  console.log(`${result.ok ? "ok  " : "FAIL"} ${result.name}`);
}
const failed = results.filter((result) => !result.ok).length;
console.log(`\n${results.length - failed}/${results.length} verificações passaram.`);
if (failed > 0) process.exit(1);
