export const AUTOMATIC_NOTIFICATIONS = [
  { type: "LIST_OPENED", title: "Lista aberta", description: "Avisa quando a lista de confirmação da pelada semanal abre." },
  { type: "PRIORITY_REMINDER", title: "Lembrete dos mensalistas", description: "Lembra os mensalistas que ainda não responderam antes do fim da prioridade." },
  { type: "WAITLIST_PROMOTED", title: "Vaga liberada", description: "Avisa o jogador que saiu da lista de espera e entrou na pelada." },
  { type: "SESSION_CANCELLED", title: "Sessão cancelada", description: "Avisa os membros ativos quando uma sessão é cancelada." },
  { type: "MURAL_OPENED", title: "Mural aberto", description: "Avisa quem esteve presente quando o Mural das Lamentações abre." },
  { type: "EXTRAORDINARY_SESSION_CREATED", title: "Nova pelada extraordinária", description: "Notifica os jogadores quando uma nova pelada extraordinária é publicada." },
  { type: "DRAW_VOTING_OPENED", title: "Abertura de votação do sorteio", description: "Notifica os mensalistas aptos a votar quando a votação dos times é iniciada." },
] as const;

export type AutomaticNotificationType = (typeof AUTOMATIC_NOTIFICATIONS)[number]["type"];

export function isAutomaticNotificationType(value: unknown): value is AutomaticNotificationType {
  return AUTOMATIC_NOTIFICATIONS.some(({ type }) => type === value);
}
