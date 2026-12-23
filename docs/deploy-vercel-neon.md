# Deploy de produção — Vercel + Neon

Runbook do primeiro deploy do SMV. **Não** rode `migrate reset` em produção. Migrations **não** entram no `npm run build` da Vercel: aplique-as manualmente com procedimento humano aprovado (abaixo).

## Projeto Vercel oficial (único)

| Campo | Valor |
| --- | --- |
| Name | `smvapp` |
| ID | `prj_PqybLKRI8MuSMkMuOQJIBhcZ8lQH` |
| URL | https://smvapp-orcin.vercel.app |

Desenvolvimento e testes usam **`npm run dev`** + `localhost`/`pelada_dev` — **nunca** Preview Vercel nem projetos Vercel extras.

### Rota aprovada de deploy (fail-closed)

O wrapper `npm run deploy:production` exige:

1. Autorização humana explícita na conversa.
2. `SMV_ALLOW_PRODUCTION_DEPLOY=I_UNDERSTAND`
3. `--commit=<sha>` idêntico ao `HEAD`
4. Working tree limpa
5. `.vercel/project.json` apontando **somente** ao projeto oficial acima
6. Target production (`--prod`); preview é rejeitado
7. `--execute` para publicar de fato (sem essa flag = só preflight)

```powershell
# Preflight (não publica)
$env:SMV_ALLOW_PRODUCTION_DEPLOY = "I_UNDERSTAND"
npm run deploy:production -- --commit=<sha-aprovado>

# Publicar (só após preflight OK + autorização)
npm run deploy:production -- --commit=<sha-aprovado> --execute
```

`vercel deploy` / `vercel link` / criação de projeto fora deste wrapper são **proibidos por política** (ainda que o CLI permita). Se o preflight falhar: pare e reporte — não improvise outro projeto.

Checks locais: `npm run check:deploy-production-preflight`.

### Preflight de release no GitHub Actions

Execute **Release preflight** em `main` com o SHA completo da ponta atual. O workflow
confere a árvore de origem e exige os jobs `validate` e `integration` bem-sucedidos
na mesma tentativa do CI de push desse SHA. Se só parte dos jobs foi reexecutada e
a tentativa não comprova os dois resultados, reexecute o CI completo.

A aprovação do preflight cobre código e evidência de CI. Antes de habilitar staging,
identifique o deployment ativo e seu SHA confiável, confirme que os aliases concordam
e compare a árvore `prisma/migrations` e o arquivo `prisma/schema.prisma` com o candidato.
Bloqueie staging se a referência ativa for desconhecida ou houver divergência.
Migrations de produção seguem o procedimento humano e separado deste runbook.

### Release prebuilt com aprovação (execução desativada)

O workflow manual conserva o preflight como padrão e serializa os runs. O modo `build_prebuilt` confere o SHA no topo de `main`, os jobs `validate` e `integration` e a CLI fixada. Instalação, build e testes que carregam dependências da aplicação executam em contêiner Linux sem credenciais, com URL inerte e chave VAPID pública. A imagem Node 24 x64 é fixada por digest. O contêiner recebe o snapshot Git, a CLI e os scripts de build e inspeção em montagens somente leitura. Somente o diretório dedicado de saída tem escrita no host. O contêiner não recebe o checkout, o socket Docker ou controles do runner. A rede usa bridge própria, bloqueio de acesso ao host e destinos privados, IPv6 desativado e saída HTTPS para downloads públicos. A saída textual do contêiner fica fora do canal de comandos do Actions. O host só valida a estrutura, empacota e cifra depois que o contêiner é removido. O isolamento depende do Docker e do kernel do runner.

O contêiner encaminha consultas DNS somente aos resolvedores IPv4 do runner na porta 53. O bloqueio de serviços do host continua ativo. Se o Docker não confirmar a remoção, o job falha com as regras de isolamento ainda ativas até o descarte do runner.

O Vercel pode selecionar uma versão principal mais nova para intervalos abertos em `engines.node`. O build fixa `24.x` somente no manifesto temporário do contêiner e exige funções `nodejs24.x` na validação do pacote. O manifesto versionado e o lockfile permanecem intactos.

O repositório é público. Arquive apenas `output.smv.cms` e `manifest.json` com retenção de um dia. O output pode conter material gerado pelo Next.js que deve permanecer privado. A embalagem usa OpenSSL CMS com AES-256-GCM e RSA-OAEP, com certificado público no build e chave privada só no ambiente `production`. O consumidor verifica o ZIP e os metadados do GitHub, decifra e verifica o digest e a estrutura antes da extração. Não use o manifesto como prova isolada da origem.

Configuração manual a confirmar antes de habilitar:

- Variáveis de repositório `SMV_RELEASE_PUBLIC_VAPID_KEY` e `SMV_RELEASE_ARTIFACT_CERT`. A primeira deve ser a chave pública já aprovada para o runtime. A segunda contém somente o certificado público do destinatário descrito abaixo.
- Ambiente `production` restrito a `main`, com revisão obrigatória e sem bypass administrativo. Mantenha `VERCEL_PROJECT_ID` e `VERCEL_ORG_ID` apontando para o projeto aprovado. Após revisão e autorização separadas, forneça `SMV_RELEASE_ARTIFACT_KEY` em PEM PKCS#8 e o token Vercel de curta duração limitado ao projeto. A autoaprovação não protege contra mudanças autoaprovadas no controlador.
- Registre o ID e o SHA do deployment atualmente servido nos dois aliases, obtidos independentemente. A segunda execução usa o mesmo SHA candidato, o run produtor concluído, a tentativa, o ID do artefato e o baseline aprovado. Aguarde a aprovação nessa execução. Não use o deploy manual fora do workflow ao mesmo tempo.

O job aprovado usa outro runner, reinstala e verifica a CLI, revalida main e a CI e exige igualdade do schema e da árvore de migrations com o baseline. Se houver diferença, siga o procedimento humano de migrations em separado. As últimas consultas antes do comando fixo `deploy --prebuilt --prod` verificam os dois aliases e a revisão dos metadados de runtime. As consultas e o deploy ainda são operações separadas. O job não instala dependências da aplicação nem executa seus artefatos. A CLI não recebe a chave de decifragem, o token do GitHub ou variáveis de banco.

#### Certificado do artefato

Em um diretório privado fora do repositório, com OpenSSL 3, gere um destinatário dedicado e obtenha o SHA-256 do SPKI em DER:

```cmd
openssl req -x509 -newkey rsa:3072 -noenc -sha256 -days 365 -subj "/CN=SMV Release Artifact" -keyout recipient.key -out recipient.pem
openssl x509 -in recipient.pem -pubkey -noout | openssl pkey -pubin -outform DER | openssl dgst -sha256
openssl pkey -in recipient.key -pubout -outform DER | openssl dgst -sha256
```

Confirme que ambos os digests coincidem por um canal confiável. Registre o digest revisado, em hexadecimal minúsculo, em `releaseRecipientFingerprint` em `scripts/release-artifact-cms.mjs`. A ausência do pin bloqueia o uso. Configure o PEM público em `SMV_RELEASE_ARTIFACT_CERT` e o PEM privado PKCS#8 somente no secret `SMV_RELEASE_ARTIFACT_KEY` do ambiente protegido. Proteja a cópia local da chave privada. A cifra valida o pin antes de chamar OpenSSL, e o consumidor confere a chave privada contra o mesmo pin antes de consultar ou decifrar o artefato. Para rotacionar, mantenha publicação e execução bloqueadas, gere outro par, revise o novo pin, substitua o certificado e o secret e use somente artefatos de novas execuções após a troca.

Sucesso exige um deployment novo, READY, com evidência de produção e os dois aliases apontando para ele. O controlador registra falhas e referências reconhecidas, verifica os aliases mesmo após erro e não repete o upload. Resultado ambíguo exige investigação manual. Nenhuma promoção separada, rollback, exclusão ou reatribuição de alias é executada pelo controlador.

O job de deploy e a entrada direta do controlador continuam bloqueados por constantes. O workflow manual tem `handoff_rehearsal=off` por padrão. Depois de revisão, merge e autorização explícita para ensaiar, aguarde `validate` e `integration` no push do SHA exato de `main` e use duas execuções do mesmo workflow:

1. Selecione `produce`, informe o SHA e deixe `build_prebuilt`, `release` e os IDs do produtor desmarcados ou vazios. O produtor confere os pins do certificado e da chave VAPID pública, cifra o pacote e publica somente o envelope CMS e o manifesto por um dia. Registre o run, a tentativa e o ID do artefato no resumo.
2. Selecione `verify` com o mesmo SHA ainda no topo de `main` e os três IDs do produtor concluído. Deixe `build_prebuilt` e `release` desmarcados. Aprove o job no ambiente `production`. O runner revalida CI, a publicação no produtor, o ZIP, o destinatário CMS, o manifesto, o digest VAPID e a estrutura do pacote em memória. O resumo registra somente a evidência da verificação. Esse job recebe apenas o token GitHub de leitura e a chave CMS, sem Vercel CLI, token Vercel ou conexão de banco.

Para rotacionar a chave VAPID pública, revise o valor de produção e o digest em `assertApprovedPublicVapid` antes do próximo ensaio. Uma execução de produção autorizada separadamente ainda é necessária para confirmar a aceitação do prebuilt pela CLI, os bindings efetivos, a resposta READY/produção e a transição dos aliases. O comando manual existente permanece disponível sob suas próprias salvaguardas.

## Segurança de banco (leia antes)

- O `.env` **local** deve conter **somente** conexões loopback/`pelada_dev`. Nunca copie `DATABASE_URL`/`DIRECT_URL` de produção para desenvolvimento.
- Credenciais de migração de produção ficam fora do fluxo rotineiro (agentes, `npm run db:migrate:local`, `.env` de dev).
- `npm run db:migrate:local` **nunca** migra produção. Não existe script npm padrão `db:migrate:production`.
- Flags (`SMV_DB_TARGET`, `SMV_ALLOW_PRODUCTION_MIGRATE`, `SMV_ALLOW_REMOTE_BOOTSTRAP`) são freios operacionais — **não** são fronteira de segurança. Isolamento real = credenciais e privilégios separados.
- Checagem de hostname sozinha **não** prova que o banco é seguro.

## Pré-requisitos

- Conta Neon (Postgres) e projeto Vercel ligados ao repositório.
- Node.js ≥ 22.12 (Prisma 7).
- Código das Fases 1–6 e as três migrations versionadas em `prisma/migrations` já no branch que será deployado.

## Variáveis de ambiente (Vercel Project → Settings → Environment Variables)

| Nome | Valor | Onde |
| --- | --- | --- |
| `DATABASE_URL` | Neon **pooled** (`…-pooler…`, `sslmode=require`) | Production (e Preview se quiser banco separado) |
| `DIRECT_URL` | Neon **direct** (sem `-pooler`) | **Não** na Vercel do app. Só no shell/CI de release humano que aplica migrate / bootstrap |
| `CRON_SECRET` | Segredo longo aleatório | Production. Protege `/api/cron/tick` e `/api/cron/push`; sem ele as rotas respondem 401. Necessário ao configurar um agendador (passo 6). |
| `NEXT_PUBLIC_VAPID_PUBLIC_KEY` | Chave pública VAPID (`npx web-push generate-vapid-keys`) | Production; sem ela o push fica desligado |
| `VAPID_PRIVATE_KEY` | Chave privada VAPID do mesmo par (Sensitive) | Production |
| `VAPID_SUBJECT` | `mailto:voce@dominio` | Production |
| `NODE_ENV` | definido pela Vercel como `production` | — |
| `SMV_RECEIPT_STORAGE` | `s3` | Production. Comprovantes **não** podem usar disco local na Vercel |
| `SMV_RECEIPT_S3_ENDPOINT` | `https://<ACCOUNT_ID>.r2.cloudflarestorage.com` | Production (API S3 do R2; **não** URL pública do bucket) |
| `SMV_RECEIPT_S3_BUCKET` | nome do bucket privado | Production |
| `SMV_RECEIPT_S3_ACCESS_KEY_ID` | API token R2 (Sensitive) | Production |
| `SMV_RECEIPT_S3_SECRET_ACCESS_KEY` | secret do token R2 (Sensitive) | Production |
| `SMV_RECEIPT_S3_REGION` | `auto` (padrão R2) | Production |

Não coloquem `.env` no Git. O runtime da app usa só `DATABASE_URL` (pool serverless com `max: 1` em `src/server/db.ts`).

### Comprovantes (Cloudflare R2)

1. Crie um bucket R2 **privado** (sem acesso público / sem custom domain público para objetos).
2. Crie um API token R2 com permissão de Object Read & Write **somente** nesse bucket.
3. Na Vercel, defina as variáveis `SMV_RECEIPT_*` acima. Sem elas (ou com `SMV_RECEIPT_STORAGE=local`), upload/download de comprovantes falha fechado — **não** há fallback para filesystem.
4. Downloads passam só por `GET /api/finance/receipts/[receiptId]` (dono ou ADMIN). A app nunca expõe URLs públicas do R2 nem credenciais ao browser.
5. Mantenha `financeAccessLocksEnabled` desligado até revisar dados de cobrança; storage R2 é independente dos locks.

## Rate limit de login (escolhas)

Contadores **em memória** falham entre lambdas Vercel — descartado.

| Opção | Prós | Contras |
| --- | --- | --- |
| **Postgres (`LoginThrottle`)** — adotado | Zero dependência nova; já no Neon | Uma escrita extra em falhas de login |
| Upstash Redis / Vercel KV | Rápido, TTL nativo | Serviço e custo extras |
| WAF / Vercel Firewall | Bloqueio na borda | Configuração fora do app |

Implementação: `src/server/auth/login-throttle.ts` (8 falhas / usuário / 15 min; 40 / IP / 15 min; bloqueio 15 min).

## Passo a passo do primeiro deploy

### 1. Congelar o código

Faça commit (e push) de tudo que entra no MVP — inclusive:

- `prisma/migrations/20261005000000_init`
- `prisma/migrations/20261018210000_match_event_types`
- `prisma/migrations/20261019120000_login_throttle`

### 2. Criar o banco Neon

1. Crie um projeto Neon (região próxima dos usuários).
2. Em **Connect**, copie a URL **pooled** → será `DATABASE_URL`.
3. Copie a URL **direct** → será `DIRECT_URL` no shell local.

### 3. Aplicar migrations (humano, fora do build Vercel)

**Desenvolvimento local:** `npm run db:migrate:local` (exige `SMV_DB_TARGET=local` + loopback/`pelada_dev`).

**Produção:** procedimento **humano aprovado**. Não use `db:migrate:local`. Não há comando npm padrão de migrate produção.

No shell de release (PowerShell exemplo), **sem** carregar o `.env` de desenvolvimento — exporte só as URLs de produção neste processo:

```powershell
$env:DATABASE_URL = "postgresql://…-pooler…/neondb?sslmode=require"
$env:DIRECT_URL = "postgresql://…(sem pooler)…/neondb?sslmode=require"
$env:SMV_DB_TARGET = "production"
$env:SMV_ALLOW_PRODUCTION_MIGRATE = "I_UNDERSTAND"

npx prisma migrate status
npx prisma migrate deploy
npx prisma migrate status
```

`prisma.config.ts` falha fechado em `migrate`/`db *` sem alvo válido. Com `SMV_DB_TARGET=production` exige também `SMV_ALLOW_PRODUCTION_MIGRATE=I_UNDERSTAND` e exige `DIRECT_URL` direta e `DATABASE_URL` no mesmo endpoint Neon, banco e schema. A verificação aceita a diferença do sufixo `-pooler` apenas em `DATABASE_URL`. Confirme as migrations aplicadas. **Não** use `migrate reset` / `db push` em produção.

### 4. Bootstrap do primeiro ADMIN (banco vazio)

```powershell
$env:SMV_ALLOW_REMOTE_BOOTSTRAP = "I_UNDERSTAND"
npm run bootstrap -- --username seu.usuario --name "Seu Nome" --modality MONTHLY --allow-remote
```

- Só funciona se não houver `Group`/`User`.
- Remoto exige `--allow-remote` **e** `SMV_ALLOW_REMOTE_BOOTSTRAP=I_UNDERSTAND`.
- Imprime a senha temporária **uma vez** — guarde offline e troque no primeiro login.
- Use `DATABASE_URL` apontando ao Neon (direto ou pooled; preferível direto para o script), nunca o `.env` local de `pelada_dev`.

### 5. Configurar a Vercel

1. Importe o repositório; Framework: Next.js; Build: `npm run build` (padrão; **sem** `migrate deploy`).
2. Defina em Production:
   - `DATABASE_URL` (pooled);
   - `CRON_SECRET`, se algum agendador for chamar `/api/cron/tick` (passo 6);
   - comprovantes: `SMV_RECEIPT_STORAGE=s3` + endpoint/bucket/chaves R2 (tabela acima; Sensitive nas secrets);
   - para notificações push: `NEXT_PUBLIC_VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` (marque como Sensitive) e `VAPID_SUBJECT`, de um par gerado só para produção (`docs/push-notifications.md`). Sem as três, o app funciona normalmente com o push desligado. Variáveis novas ou alteradas só valem depois de um novo deploy.
3. Deploy a partir do branch aprovado.
4. Abra `https://<dominio>/login`, entre com a senha temporária e troque a senha.

### 6. Cron (desligado no plano Hobby)

Hoje **não há cron**: o `vercel.json` que agendava `GET /api/cron/tick` a cada 15 minutos foi removido (commit `8132322`), porque o plano Hobby só aceita cron no máximo uma vez por dia. As páginas chamam `syncSessionsForRead` sob demanda (abertura de lista, sessões semanais, prazos), então o app funciona sem ele; a diferença é que nada acontece enquanto ninguém abre o app.

Para reativar:

- **Plano Pro**: recrie o `vercel.json` com `{ "crons": [{ "path": "/api/cron/tick", "schedule": "*/15 * * * *" }] }` e defina `CRON_SECRET`; a Vercel envia `Authorization: Bearer $CRON_SECRET` sozinha.
- **Hobby**: um cron diário é aceito, mas não substitui o tick de 15 minutos. Outra opção é um agendador externo chamando a rota com o cabeçalho `Authorization: Bearer <CRON_SECRET>`.

A rota continua protegida: sem `CRON_SECRET` definido, ou com segredo errado, responde 401.

#### Preparar o agendamento de Web Push

As telas e ações agendam um lote após o commit. Para recuperar trabalho mesmo sem tráfego no app, prepare um agendador externo inicialmente pausado, com uma execução por minuto de `POST https://smvapp-orcin.vercel.app/api/cron/push`. Envie `Authorization: Bearer <CRON_SECRET>` a partir do armazenamento de segredos do agendador. Use timeout de 35 segundos, sem sobreposição nem reenvio imediato da chamada HTTP. Nenhum cron é instalado por este repositório.

O endpoint de push aguarda um lote limitado e não executa a agenda de sessões. O outbox e as entregas em PostgreSQL preservam o trabalho entre invocações. Cada chamada recupera entregas pendentes, leases vencidos e tentativas já devidas. A resposta distingue o gate desligado (HTTP 200 e `dispatch.reason=disabled`) de configuração inválida ou erro interno (HTTP 503). Falhas individuais ficam nos contadores e no histórico de entregas.

`GET /api/cron/tick` mantém a agenda existente de sessões e lembretes. Para prazos e aberturas sem tráfego, agende esse tick separadamente, somente quando as operações de sessão estiverem autorizadas. Sem ele, o motor continua avaliando prazos e lembretes nas leituras relevantes.

Para ativar em um release futuro já aprovado:

1. Aplique a migration de supressão antes de publicar o código e mantenha `PUSH_DISPATCH_ENABLED` desligado durante a implantação inicial.
2. Verifique VAPID, a autenticação do agendador e o monitoramento de `dispatch.reason`, `sent`, `failed` e da fila pendente.
3. Defina `DISPATCH_AFTER` como um instante ISO 8601 com fuso, em UTC, no início da janela de ativação autorizada. Não reutilize cortes de testes ou anteriores à ativação. O dispatcher também descarta para envio avisos com mais de 24 horas e ignora fixtures `SMOKE_DISPATCH:` no caminho periódico.
4. Publique as variáveis aprovadas com `PUSH_DISPATCH_ENABLED=true` e só então retome o agendador. Confira os primeiros lotes com contas que consentiram. O botão **Enviar teste** em Conta continua sendo um envio direto.
5. Se houver problema, pause o agendador e publique um deployment com `PUSH_DISPATCH_ENABLED` desligado ou restaure o último deployment desativado. Pausar só o agendador não interrompe os envios pós-resposta. Preserve o corte e o histórico de entregas.

### 7. Smoke test pós-deploy

- [ ] Login + troca de senha (`__Host-smv_session` em HTTPS)
- [ ] Lista / sorteio / apito de partida
- [ ] `/live` atualiza (poll; aba oculta para)
- [ ] `/stats` carrega
- [ ] Ferramentas “dev reset” **não** aparecem
- [ ] `GET /api/cron/tick` sem secret → 401; com secret (se `CRON_SECRET` estiver definido) → `{ ok: true, … }`
- [ ] Conta → Ativar notificações → Enviar notificação de teste chega no Android e no iPhone instalado (`docs/push-notifications.md`)
- [ ] Declaração de pagamento com comprovante grava no R2; download autenticado em `/api/finance/receipts/[id]` funciona para dono/ADMIN e 403 para outros
- [ ] Sem `SMV_RECEIPT_STORAGE=s3` completo, upload de comprovante falha (não grava em disco da Vercel)

## Rollback (cuidados)

| Situação | Ação |
| --- | --- |
| Bug só de app | Redeploy do commit anterior na Vercel (DB intacto) |
| Migration já aplicada | **Não** apague o banco. Corrija com migration seguinte ou hotfix de app. Rollback de schema em Postgres exige migration reversa escrita à mão |
| Bootstrap errado em banco ainda vazio | Só antes de dados reais: dropar o projeto Neon / recriar branch e repetir migrate + bootstrap |
| Comprometimento de `CRON_SECRET` | Rotacione na Vercel; o tick antigo passa a 401 |

## O que este runbook **não** faz

- Não reseta Neon nem roda bootstrap automaticamente no deploy.
- Não coloca `prisma migrate deploy` no build da Vercel (evita corridas e surpresas em Preview).
- Não versiona senhas, `.env` ou client gerado (`src/generated/` no `.gitignore`; `postinstall` regenera).
