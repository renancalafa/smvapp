import type { Metadata } from "next";
import Link from "next/link";
import { LogoutForm } from "@/components/logout-form";
import {
  darkBtnDanger,
  darkBtnSecondary,
  darkCardPad,
  darkHeroGradient,
  darkMuted,
  darkMutedXs,
  darkSectionLabel,
  darkTitle,
} from "@/lib/ui/dark-surfaces";
import { requireViewer } from "@/server/auth/dal";
import { getOwnAccountProfile } from "@/server/modules/members/queries";
import { countPushSubscriptions, getVapidPublicKey } from "@/server/modules/notifications/push";
import { MODALITY_LABEL, ROLE_LABEL, STATUS_LABEL } from "../labels";
import { InstallHint } from "./install-hint";
import { ProfileForm } from "./profile-form";
import { PushSettings } from "./push-settings";

export const metadata: Metadata = { title: "Conta" };

export default async function AccountPage() {
  const viewer = await requireViewer();
  const [pushDeviceCount, profile] = await Promise.all([
    countPushSubscriptions(viewer.user.id),
    getOwnAccountProfile(viewer.group.id, viewer.member.id, viewer.user.id),
  ]);
  if (!profile) throw new Error("Perfil da conta não encontrado.");

  const displayName = profile.nickname
    ? `${profile.user.name} (${profile.nickname})`
    : profile.user.name;

  return (
    <section className="mx-auto flex w-full max-w-2xl flex-col gap-5 text-smv-cream sm:gap-6">
      <header
        className="overflow-hidden rounded-3xl border border-white/10 p-5 shadow-lg shadow-smv-navy/25 ring-1 ring-white/5 sm:p-6"
        style={{ backgroundImage: darkHeroGradient }}
      >
        <p className={darkSectionLabel}>Sua conta</p>
        <h1 className={`mt-2 ${darkTitle}`}>{displayName}</h1>
        <p className={`mt-1 ${darkMuted}`}>@{profile.user.username}</p>
        <dl className="mt-4 grid grid-cols-1 gap-2 sm:grid-cols-3">
          <div className="rounded-xl bg-black/25 px-3 py-2.5 ring-1 ring-white/10">
            <dt className={darkMutedXs}>Papel</dt>
            <dd className="mt-0.5 text-sm font-medium text-white">{ROLE_LABEL[viewer.member.role]}</dd>
          </div>
          <div className="rounded-xl bg-black/25 px-3 py-2.5 ring-1 ring-white/10">
            <dt className={darkMutedXs}>Modalidade</dt>
            <dd className="mt-0.5 text-sm font-medium text-white">
              {MODALITY_LABEL[viewer.member.modality]}
            </dd>
          </div>
          <div className="rounded-xl bg-black/25 px-3 py-2.5 ring-1 ring-white/10">
            <dt className={darkMutedXs}>Situação</dt>
            <dd className="mt-0.5 text-sm font-medium text-white">
              {STATUS_LABEL[viewer.member.status]}
            </dd>
          </div>
        </dl>
      </header>

      <ProfileForm
        username={profile.user.username}
        name={profile.user.name}
        nickname={profile.nickname}
        email={profile.user.email}
      />

      <InstallHint />

      <PushSettings vapidPublicKey={getVapidPublicKey()} deviceCount={pushDeviceCount} />

      <section className={`flex flex-col gap-3 ${darkCardPad}`}>
        <div>
          <h2 className={darkSectionLabel}>Atalhos</h2>
          <p className={`mt-1 ${darkMuted}`}>Pagamentos, estatísticas e segurança da conta.</p>
        </div>
        <div className="grid gap-2 sm:grid-cols-2">
          <Link href="/pagamentos" className={darkBtnSecondary}>
            Pagamentos
          </Link>
          <Link href={`/stats/players/${viewer.member.id}`} className={darkBtnSecondary}>
            Minhas estatísticas
          </Link>
          <Link href="/stats" className={darkBtnSecondary}>
            Estatísticas
          </Link>
          <Link href="/change-password" className={darkBtnSecondary}>
            Trocar senha
          </Link>
        </div>
        <LogoutForm buttonClassName={`w-full ${darkBtnDanger}`} />
      </section>
    </section>
  );
}
