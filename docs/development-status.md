# Estado do desenvolvimento — 2026-12-19

| Referência | Situação |
| --- | --- |
| Mainline verificado | fc3e9e5cada508b4a006b86747554a79a238946d. A PR #10 foi incorporada por squash e fixou a Vercel CLI 69.2.0. A execução nativa Linux x64 e os checks validate e integration passaram no mainline. |
| Desenvolvimento | C:/js/smvapp, recovery/panela-v1 em 7fc3ca9, com WIP local. O histórico de migrations de mainline inclui a migration protegida de timestamps do Mural, ausente no checkout de desenvolvimento. |
| Phase 3.4 | O rascunho original permanece em tmp/cd-phase-3-staging. A integração 3.4.1 está em tmp/cd-phase-3-staging-integration. O staging e a execução direta do controlador estão desativados. O preflight continua sem credenciais Vercel. |
| Produção | Aliases, migrations aplicadas, gate de push e scheduler não foram reconfirmados nesta integração. Consulte o [runbook](deploy-vercel-neon.md) antes de qualquer operação autorizada. |

## Pendências

- A PR #11 (`27492bdc730fefe12cd191a91e44b1dd6845e478`) comprovou o build prebuilt sem credenciais no Linux x64 e a presença do adaptador Prisma e de `pg`. A integração inclui job isolado opcional para gerar e verificar a saída. Publicação e uploader seguem fora do escopo.
- Phase 3.4.4B gera pacote e manifesto locais. Phase 3.4.4C integra o uploader prebuilt em runner independente, com aprovação e validação contra metadados do GitHub. Publicação, job de staging e execução direta continuam desativados.
- Phase 3.4.4D distingue upload confirmado, falha e estado indeterminado, e revalida os dois aliases após cada tentativa sem executar recuperação automática.
- Faltam executar o novo job em ambiente hospedado, conferir o ZIP real do GitHub e confirmar referências emitidas pela CLI, estado de promoção pendente, bindings de runtime e recuperação pós-falha em ensaio descartável separado.
- Fazer ensaio hospedado sob autorização separada antes de habilitar staging. Em manutenção solo, a autoaprovação não impede que mudanças nos workflows controlem as credenciais.
- Manter como decisões abertas o reposicionamento da fila, a formação manual abaixo do mínimo e o fluxo administrativo adicional para correções históricas. Sorteio de opção única continua com confirmação explícita.
