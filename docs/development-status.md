# Estado da entrega — 2026-12-23

- **Mainline de referência:** `f3f9c4ef5b1874ec3ddc28527095dd7235b96a86`. A CLI Vercel 69.2.0, a validação Linux, o ensaio cifrado e os guards de bindings e Node estão em main.
- **Release direto:** o ensaio cifrado real passou em 2026-12-23. Produtor `51443750626`, tentativa 1, artefato `17709289470`; verificador protegido `51444730258`, 18.401.848 bytes e 1.130 entradas. O job de deploy foi pulado. Os aliases permanecem em `dpl_GbKTQ1rv5pF6PPmZfE6o5QPfniav` (`e40bbdf91ce62af06cf4dafe2dbb27f03b5279ef`).
- **Histórico preservado:** PR #11 contém a prova Linux do build e do empacotamento Prisma. PR #12 contém o rascunho anterior de staging. Os worktrees e o WIP de desenvolvimento permanecem separados.
- **Ativação em revisão:** `cd/prebuilt-production-activation` permite apenas despacho explícito em `main` protegido, com aprovação do ambiente `production` e evidência do job autenticada pelo GitHub. Em mainline, os bloqueios constantes ainda estão ativos.
- **Decisão de runtime:** Node.js `24.x` e a transição desde o baseline `26.x` foram aprovados tecnicamente. A primeira entrega continua sujeita a autorização operacional.
- **Pendências:** revisar o PR de ativação e obter autorização separada para a primeira entrega. O operador confirmou o token limitado ao projeto, a configuração de bindings e o controle negativo. O token informado expira em **2027-01-15**. Consulte o [runbook](deploy-vercel-neon.md).
- **Validação do PR de release:** o job `Prebuilt container validation` usa um runner Linux separado e uma chave pública VAPID sintética. Testa a fronteira do contêiner, executa o build completo e confere a estrutura e o empacotamento em memória. O job não acessa o ambiente `production`, não cifra e não publica artefatos.
