# Rotativos com time oficial incompleto

Novas sessões semanais e extraordinárias registram `officialIncompleteTeam`.
Em Rotativos, a formação usa três times completos e, se houver excedentes,
um quarto time oficial com o restante. Times Fixos continua limitado a três
times. Sessões existentes mantêm regras e blocos `ROTATION_POOL` históricos.

Os geradores usam tamanhos explícitos na divisão do elenco. Para comparar
forças, normalizam as somas pelo tamanho completo. As alocações permanentes
entram no cálculo de distância, com pareamento que preserva o tamanho dos
times. A Panela continua fixa. O total de força salvo em cada time representa
seus jogadores fixos.

A escalação compara combinações inteiras de jogadores disponíveis de times
em descanso. Usa níveis do sorteio, cobertura de níveis e distância para a
força do adversário. A diferença total é comparada em passos de meia estrela.
Quando os snapshots avançados estão completos, a estratégia do sorteio
desempata antes da justiça por exposições. A justiça considera jogos em que o
jogador atuou emprestado, incluindo continuidade, e a data dos empréstimos.
Na falta de snapshot geral, o cálculo usa valor neutro 3 e prioriza seleções
com menos dados ausentes. Esse valor não altera a nota do jogador. Sem
snapshots avançados completos, usa somente o critério geral.
Com até 16 candidatos, compara todas as combinações. Para elencos maiores,
limita a busca a 512 escalações parciais por tamanho e compara combinações
completas ao final.

A prévia não grava a escalação nem o histórico. O apito revalida a escalação
sob o lock da sessão e confirma os empréstimos com os jogadores da partida.
Uma vaga estrutural sem jogador elegível impede o início. Uma ausência em vaga
fixa continua usando o mecanismo de substituição existente.

## Compatibilidade de implantação

A migração é aditiva. Os marcadores têm valores padrão que preservam o modo
legado. Aplicar a migração antes do código. Antes de ativar o novo modo em
produção, preparar uma versão de rollback que conheça o quarto time incompleto
e rejeite apitos sem escalação válida. Manter a migração aplicada no rollback.
Evitar retornar a uma versão que trate o quarto time como completo depois de
existirem sessões com a nova formação. Não converter partidas históricas.
