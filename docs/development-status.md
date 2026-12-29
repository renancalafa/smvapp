# Estado da entrega — 2026-12-27

- **Produção verificada em 2026-12-27:** SHA `2f2b2ef2de9b237dd821f91d3c90cb61a7fb6e96`, deployment `dpl_6A5brs3KB9snfKRjF2PSbdFtmuQr`, Node `24.x`. Ambos os aliases verificaram READY com os 13 nomes de bindings de aplicação esperados. O operador confirmou painel autenticado, Estatísticas e Histórico. Nenhuma migration foi necessária.
- **CI/CD concluído:** o [workflow 52176801221](https://github.com/renancalafa/smvapp/actions/runs/52176801221) fez o upload do prebuilt após verificar o artefato cifrado. Vercel manteve os domínios no baseline anterior devido ao estado de Instant Rollback. A promoção manual do mesmo deployment foi autorizada e executada pelo operador. A conclusão de falha do workflow permanece como evidência da ausência de promoção automática naquela execução. Uma execução automática inteiramente verde em condições normais ainda está por ser observada.
- **Rollback de referência:** `dpl_GbKTQ1rv5pF6PPmZfE6o5QPfniav`, SHA `e40bbdf91ce62af06cf4dafe2dbb27f03b5279ef`, Node `26.x`. Confirme a elegibilidade no painel antes de usar. Consulte o [runbook](deploy-vercel-neon.md#recuperação-quando-instant-rollback-estiver-ativo).

- **Histórico de validação:** o incidente de empacotamento do Prisma e pg em 2026-12-25 foi revertido. O prebuilt corrigido passou no smoke manual em Preview protegido. O workflow do Preview permaneceu falho na checagem do desafio anônimo. O PR #18 corrigiu a interpretação do HTTP 302 SSO. O operador removeu a exceção de firewall usada no smoke. Consulte o [runbook](deploy-vercel-neon.md#smoke-de-runtime-em-preview-protegido).

- **Mainline de referência deste fechamento:** `2f2b2ef2de9b237dd821f91d3c90cb61a7fb6e96`. A entrega usa a CLI Vercel 69.2.0 e o fluxo prebuilt com aprovação em `production`. O runbook preserva a evidência do ensaio cifrado de 2026-12-23.
- **Histórico preservado:** PR #11 contém a prova Linux do build e do empacotamento Prisma. PR #12 contém o rascunho anterior de staging. Os worktrees e o WIP de desenvolvimento permanecem separados.
- **Operação futura:** cada release requer autorização, SHA atual de `main`, CI verde, artefato verificado e aprovação do ambiente protegido. O operador validou e configurou o token substituto limitado ao projeto. Confirme validade e escopo antes de cada janela.
- **Validação do PR de release:** o job `Prebuilt container validation` usa um runner Linux separado e uma chave pública VAPID sintética. Testa a fronteira do contêiner, executa o build completo e confere a estrutura e o empacotamento em memória. O job não acessa o ambiente `production`, não cifra e não publica artefatos.

## BUG-05 — Sorteio com 18 participantes — 29/12/2026

Correção aprovada no commit 7acce8e e isolada para revisão sobre origin/main (3e354dc), sem publicação. A geração v2 e v3 mantém a distância mínima obrigatória e prioriza a [sobreposição recomendada](architecture.md#diversidade-entre-opções-de-sorteio-comparação-de-partições). A [pré-votação](pre-voting.md) mostra o aviso ao ADMIN sem exigir aceite nem alterar o estado do sorteio.

Nas regressões locais, o trio forçado em 3 × 6 gerou opções com distância 7 e sobreposição 4. Com panela fixa, os valores foram 6 e 3. A v2 e as estratégias A e C mantiveram diferença de força zero nos dois cenários. Nove comparações de sorteios já válidos em 3 × 5, 4 × 5 e 3 × 6 reproduziram os resultados da base.

Passaram os testes de equilíbrio v2 (28), v3 (65), ordem do elenco (6), panela (71), integração v3 (18), antecipação (48), os cenários do BUG-05 e a regressão de pré-votação com PostgreSQL local isolado. O teste confirmou a privacidade da prévia e a abertura explícita da votação.

**Aceite manual pendente no navegador.** Conferir os quatro valores do aviso na prévia administrativa, editar e restaurar as opções, verificar que o aviso desaparece dentro da recomendação e testar os caminhos de refazer e iniciar votação sem oficialização automática.
