# Estado da entrega — 2026-12-23

- **Mainline de referência:** `fc3e9e5cada508b4a006b86747554a79a238946d`. A CLI Vercel 69.2.0 fixada e seu verificador Linux estão em main.
- **Release direto:** implementação em `cd/approval-gated-production`. O ensaio manual em `main` usa os pins revisados do certificado e da chave VAPID pública. O produtor publica somente o artefato cifrado mediante seleção explícita, e o consumidor aprovado verifica o pacote em memória. O job de deploy e a execução direta do controlador permanecem bloqueados.
- **Histórico preservado:** PR #11 contém a prova Linux do build e do empacotamento Prisma. PR #12 contém o rascunho anterior de staging. Os worktrees e o WIP de desenvolvimento permanecem separados.
- **Pendências:** revisar a alteração e autorizar separadamente o ensaio cifrado real em `main`. O primeiro deploy requer autorização separada e verificação da transição de aliases e dos bindings efetivos. Consulte o [runbook](deploy-vercel-neon.md).
- **Validação do PR de release:** o job `Prebuilt container validation` usa um runner Linux separado e uma chave pública VAPID sintética. Testa a fronteira do contêiner, executa o build completo e confere a estrutura e o empacotamento em memória. O job não acessa o ambiente `production`, não cifra e não publica artefatos.
