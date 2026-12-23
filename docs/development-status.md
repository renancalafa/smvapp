# Estado da entrega — 2026-12-23

- **Mainline de referência:** `fe1840bf540ad0e4135c29997fe67f2cbefdec0d`. A CLI Vercel 69.2.0 fixada, sua validação Linux e o ensaio cifrado estão em main.
- **Release direto:** o ensaio cifrado real passou em 2026-12-23. Produtor `51443750626`, tentativa 1, artefato `17709289470`; verificador protegido `51444730258`, 18.401.848 bytes e 1.130 entradas. O job de deploy foi pulado. Os aliases permanecem em `dpl_GbKTQ1rv5pF6PPmZfE6o5QPfniav` (`e40bbdf91ce62af06cf4dafe2dbb27f03b5279ef`).
- **Histórico preservado:** PR #11 contém a prova Linux do build e do empacotamento Prisma. PR #12 contém o rascunho anterior de staging. Os worktrees e o WIP de desenvolvimento permanecem separados.
- **Preparação:** `cd/prebuilt-activation-prep` separa bindings do projeto dos nomes de plataforma revisados, exige evidência do runtime nos aliases e preserva a checagem de revisão antes e depois do upload. Os dois bloqueios de deploy continuam ativos.
- **Decisão de runtime:** Node.js `24.x` e a transição desde o baseline `26.x` foram aprovados tecnicamente. A primeira entrega continua sujeita a autorização operacional.
- **Pendências:** validar o token de escopo restrito, confirmar a configuração de runtime e bindings de produção e revisar os guards de ativação em alteração separada. Consulte o [runbook](deploy-vercel-neon.md).
- **Validação do PR de release:** o job `Prebuilt container validation` usa um runner Linux separado e uma chave pública VAPID sintética. Testa a fronteira do contêiner, executa o build completo e confere a estrutura e o empacotamento em memória. O job não acessa o ambiente `production`, não cifra e não publica artefatos.
