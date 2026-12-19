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


### Staging prebuilt (arquitetura aprovada, execução desativada)

O job opcional `prebuilt` roda em Linux x64 descartável, sem credenciais Vercel ou ambiente de produção. Após o preflight, ele revalida o SHA e a CI, gera `.vercel/output` em um snapshot Git isolado e inspeciona a saída no mesmo runner. A opção `build_prebuilt` é desligada por padrão. A saída não é publicada e o staging segue desativado. Usa a CLI 69.2.0 e o verificador fixados, configuração local mínima e sintética, dependências travadas e Prisma generate. Não usa vercel pull nem banco. O build recebe URL inerte e configuração pública de teste; segredos e bindings de aplicação ficam no runtime. Para um artefato futuro de produção, valide os valores NEXT_PUBLIC_* no build.

O rascunho do uploader usa outro runner Linux e o ambiente `production` como gate de aprovação. O job e o ponto de entrada do controlador permanecem desativados. Preflight sem credenciais Vercel e o procedimento manual guardado continuam disponíveis.

**Prova local em 2026-12-19.** No SHA fc3e9e5cada508b4a006b86747554a79a238946d, o verificador e a CLI Windows x64 69.2.0 passaram. Com HOME e config isolados, project.json sintético, arquivo de ambiente vazio e sem pull, build --prod avançou até a resolução de @vercel/next. Sem acesso aos pacotes, retornou Request failed; com acesso, falhou em EPERM ao criar um symlink no cache do builder. O config.json parcial declarou Build Output API v3, sem funções, estáticos ou Prisma gerado. Nenhuma dependência de autenticação foi observada até esse ponto; a execução completa segue sem comprovação.

**Proposta original da prova Linux (histórico).** Em mudança separadamente aprovada, usar o runner Linux x64 e Node 24 de validate para executar somente o build local, com npm público, verificação da CLI, HOME isolado, configuração sintética e URL inerte. Exigir saída v3 com funções, estáticos e Prisma nos bundles. Não publicar artefatos nem usar Vercel secrets nessa prova.

**Prova Linux aceita.** A PR #11, no commit `27492bdc730fefe12cd191a91e44b1dd6845e478`, gerou saída v3 com Node 24, sem credenciais. O adaptador Prisma foi encontrado nos chunks de servidor e `pg` foi inicializado a partir dos arquivos mapeados, sem conexão. `scripts/build-release-prebuilt.sh` e `scripts/verify-release-prebuilt.mjs` reaproveitam a prova. Ainda faltam a execução hospedada deste novo job e a validação do futuro handoff.

### Pacote local e validação do handoff

Depois da inspeção do build, o runner gera apenas `output.smv` e `manifest.json` em um diretório temporário. O payload usa um formato sem compressão com inventário e limites de tamanho. Contém a árvore de deploy `.vercel/output`. Diagnósticos e metadados auxiliares de build ficam de fora. Fontes explícitas de `filePathMap` são copiadas para `.vercel/output/_smv_files` e os mapas são ajustados sem mudar os destinos lógicos das funções. O pacote preserva aliases internos permitidos e exclui arquivos de credenciais, referências fora da árvore e alterações de ambiente ou agendas.

O manifesto registra o SHA-256 do payload, repositório, commit, árvore, workflow, run, tentativa e versão da CLI. Para validar um handoff futuro, o consumidor deverá obter via API autenticada do GitHub o run concluído e o registro do artefato. O ID esperado e a árvore Git devem vir de evidência independente do manifesto. O validador calcula o digest do ZIP recebido, aceita apenas os dois arquivos esperados e confere o nome específico da tentativa (`smv-prebuilt-<run>-<attempt>`) e o digest do payload antes de extrair em um diretório novo. O manifesto sozinho não comprova proveniência. Como a origem precisa estar concluída com sucesso, o futuro consumidor roda após a conclusão do run produtor.

A inspeção de credenciais detecta caminhos e padrões conhecidos. O isolamento do build sem segredos continua sendo a proteção primária. Esta fase não publica artefatos.

### Uploader prebuilt independente (desativado)

O checkout do controlador vem do SHA em main, separado do artefato. O job instala e verifica a CLI travada sem scripts de ciclo de vida. Os inputs separam o ID do run produtor, sua tentativa e o ID de artefato selecionado. O controlador consulta os metadados autenticados do GitHub e exige êxito do job `prebuilt` em outro run concluído no mesmo SHA. O download assinado recebe uma requisição sem cabeçalho de autorização.

Após aprovação, o controlador revalida main e os dois jobs de CI. Valida ZIP, manifesto e payload antes da extração. O diretório extraído contém somente o output aprovado. CLI, controlador e configuração ficam fora dele. A única chamada de upload prevista é a CLI nativa, com `deploy --prebuilt --prod --skip-domain`, sem install, build ou execução de código do artefato. O token Vercel fica restrito a essa etapa, fora dos argumentos e dos arquivos. A comparação do Prisma e os controles de baseline, aliases e metadados do runtime continuam obrigatórios.

A confiança no controlador depende do código revisado em main e da proteção do ambiente de aprovação. Autoaprovação por um único mantenedor não isola mudanças no controlador. Antes de habilitar qualquer execução, ensaie o ZIP real emitido pelo GitHub, a resolução dos mapas e a resposta da CLI sem dados de produção. Confirme também que as funções mantêm os bindings corretos e que os aliases permanecem no baseline. Nomes de variáveis e metadados de revisão não provam os valores efetivos do runtime.

### Resultado do upload e recuperação

O controlador tenta o upload uma única vez. Mesmo com timeout ou saída diferente de zero, ele aproveita referências completas em registros JSON ou URLs canônicas reconhecidas. A referência serve para consulta na API oficial, sem acessar a aplicação implantada. O diagnóstico omite a saída bruta da CLI e registra o ID conhecido e o identificador da tentativa para investigação manual.

- **Staged confirmado.** A API identifica o projeto e a tentativa exata, confirma READY e promoção pendente, e os aliases e metadados de runtime passam pela verificação posterior. Um erro da CLI recuperado por essa evidência continua registrado como aviso.
- **Falha confirmada.** O processo não chegou a iniciar ou a API confirma ERROR/CANCELED para a tentativa exata.
- **Estado indeterminado.** Uma referência ausente, conflitante ou sem confirmação da API bloqueia o fluxo. Alterações de alias ou metadados também bloqueiam, mesmo quando o artefato foi confirmado como staged. Verifique o histórico de deploy e os aliases antes de considerar outra tentativa.

Após cada tentativa, os dois aliases são verificados de forma independente. Erros posteriores são relatados junto com o erro original. Não há nova chamada automática de upload, promoção, exclusão, rollback ou alteração de aliases.

O [CLI](https://vercel.com/docs/cli/deploy) documenta URL em stdout ou JSON no modo não interativo, e a [API](https://vercel.com/docs/rest-api/deployments/get-a-deployment-by-id-or-url) aceita ID ou hostname e distingue READY de promoção. O ensaio descartável ainda precisa confirmar os formatos reais de saída normal e parcial da CLI 69.2.0, o host canônico, o valor STAGED com aliasAssigned=false e a presença dos metadados da tentativa na API. Valores ausentes ou diferentes permanecem bloqueantes.

O desenho anterior enviava fonte para build remoto. A implementação Phase 3.4 usa somente a arquitetura prebuilt descrita acima.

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
