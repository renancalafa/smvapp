# Estado da entrega — 2026-12-26

- **Preview protegido em revisão:** o modo manual reutiliza o artefato cifrado e a aprovação existente. O smoke hospedado de `/api/night-nav` depende de autorização e das condições de isolamento do [runbook](deploy-vercel-neon.md#smoke-de-runtime-em-preview-protegido).

- **Incidente em 2026-12-25:** o primeiro prebuilt de `191f360cebcc0278fe9a7887282e6d5b1402483c` falhou ao carregar aliases hash do Prisma e pg em produção. Instant Rollback restaurou os dois aliases para `dpl_GbKTQ1rv5pF6PPmZfE6o5QPfniav`. A correção isolada expande diretórios mapeados e testa a árvore final em Linux Node 24, offline. O smoke hospedado sem promoção continua pendente. Consulte o [runbook](deploy-vercel-neon.md).

- **Mainline de referência deste trabalho:** `cf42a77e7851ce195538f4e72b9d88359c584ccc`. Inclui a CLI Vercel 69.2.0, os guards de bindings e Node, a ativação do workflow de produção e a correção de empacotamento.
- **Release direto:** o ensaio cifrado real passou em 2026-12-23. Produtor `51443750626`, tentativa 1, artefato `17709289470`; verificador protegido `51444730258`, 18.401.848 bytes e 1.130 entradas. O job de deploy foi pulado. Os aliases permanecem em `dpl_GbKTQ1rv5pF6PPmZfE6o5QPfniav` (`e40bbdf91ce62af06cf4dafe2dbb27f03b5279ef`).
- **Histórico preservado:** PR #11 contém a prova Linux do build e do empacotamento Prisma. PR #12 contém o rascunho anterior de staging. Os worktrees e o WIP de desenvolvimento permanecem separados.
- **Release aprovado por ambiente:** produção exige despacho explícito em `main` protegido, aprovação do ambiente `production` e evidência do job autenticada pelo GitHub. Node.js `24.x` e a transição desde o baseline `26.x` foram aprovados tecnicamente. Outra tentativa de produção exige autorização operacional.
- **Credencial de release:** o operador confirmou o token limitado ao projeto, a configuração de bindings e o controle negativo. O token informado expira em **2027-01-15**. Consulte o [runbook](deploy-vercel-neon.md).
- **Validação do PR de release:** o job `Prebuilt container validation` usa um runner Linux separado e uma chave pública VAPID sintética. Testa a fronteira do contêiner, executa o build completo e confere a estrutura e o empacotamento em memória. O job não acessa o ambiente `production`, não cifra e não publica artefatos.
