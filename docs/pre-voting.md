# Pré-votação do sorteio

O sorteio novo é gerado em `PRE_VOTING` e só aparece em consultas e telas
administrativas autorizadas. A geração trava os IDs dos participantes.
Respostas de espera continuam separadas da alocação. A remoção de um
participante, a inclusão excepcional, a confirmação administrativa e a
promoção manual ou automática não alteram o elenco travado. A desativação
de um membro mantém a inscrição desse participante enquanto o elenco estiver
travado. Presença e modalidade continuam independentes da composição.

A prévia administrativa compara os times regulares da composição atual conforme a [regra de diversidade](architecture.md#diversidade-entre-opções-de-sorteio-comparação-de-partições). Se a sobreposição exceder a recomendação, o aviso mostra o máximo recomendado e o observado, a distância mínima exigida na geração e a distância atual. Edições e restaurações atualizam o aviso. O ADMIN pode continuar a revisão ou refazer o sorteio. O aviso não grava aceite, não abre votação e não oficializa times.

A abertura explícita valida o elenco, recalcula a diversidade e inicia a
votação, sem prazo. Para uma opção única, o botão confirma a composição e a
torna oficial. A revisão informada para aceitar diversidade abaixo do mínimo
precisa corresponder à composição atual. Distância zero nunca permite abrir.

Cada opção guarda a composição gerada. Cada edição registra as alocações,
forças, revisão e identificador da operação no histórico administrativo.
As alterações da composição, os totais e o registro de auditoria são gravados
na mesma transação. O lock da sessão serializa a edição com abertura de voto,
refação, alterações de elenco e edição concorrente. A restauração reinicia a
cadeia de desfazer e preserva o histórico anterior. A refação de um rascunho
preserva o elenco e a ausência de promoção automática durante a transação.

## Compatibilidade e rollback

A migração acrescenta um valor de enum, uma revisão padrão e um snapshot
opcional. Sorteios históricos e votações iniciadas antes da migração mantêm
seu estado. Para produção, aplicar a migração sem gravar rascunhos, publicar
um deploy intermediário que entenda `PRE_VOTING`, oculte rascunhos nas
consultas públicas e proteja seu elenco, e drenar as instâncias antigas.
Só então publicar o produtor de rascunhos.

Depois de criar rascunhos, manter a migração aplicada e reverter somente para
um artefato compatível que preserve a privacidade e o bloqueio do elenco.
O artefato anterior à migração pode falhar ao decodificar o novo status.
