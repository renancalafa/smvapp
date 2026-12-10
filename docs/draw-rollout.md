# Rotativos, pré-votação e aviso de votação

## Ordem de publicação

1. Preparar um artefato de compatibilidade baseado na versão validada das
   três fases. Manter a criação de sessões com o novo Rotativos, a geração
   em pré-votação e a produção do novo aviso desativadas nesse artefato.
   Ele deve conseguir operar times incompletos, ocultar rascunhos de não
   administradores e manter seu elenco travado. O cliente Prisma deve
   reconhecer os dois novos valores, enquanto a tela administrativa mantém
   as seis chaves anteriores. Manter o dispatcher dos seis tipos existentes
   e excluir explicitamente o sétimo da seleção, mesmo durante um rollback.
2. Aplicar as migrações aditivas `20261210000000_official_incomplete_team`,
   `20261210010000_draw_pre_voting` e
   `20261210020000_draw_voting_notification_type`, nessa ordem. Elas não
   inserem registros com os novos valores. Validar a versão antiga e o
   artefato de compatibilidade contra a estrutura migrada.
3. Publicar o artefato de compatibilidade. Confirmar que os aliases apontam
   para ele, que o URL antigo segue protegido e que as execuções antigas
   terminaram conforme o limite efetivo do ambiente.
4. Aplicar `20261210020100_draw_voting_notification_setting`. Confirmar
   sete chaves, o novo valor habilitado e as seis configurações anteriores
   preservadas. Verificar que nenhum aviso novo foi criado pela migração.
5. Publicar a versão final. Preservar o master gate, o cutoff, VAPID e
   agendadores. Verificar rotas e dados sem criar eventos de teste.

## Rollback

Manter as migrações e apontar para o artefato intermediário validado.
Ele deve preservar elencos e resultados, recusar apitos com vagas, ocultar
rascunhos, manter seu bloqueio e deixar os avisos do sétimo tipo no histórico
sem enviá-los. Validar também a continuidade dos seis tipos anteriores.
Clientes Prisma antigos podem falhar ao ler um rascunho ou a sétima chave.
O artefato precisa de validação de release antes de qualquer mudança em produção.

O aviso é criado somente na abertura explícita de votação com múltiplas opções.
O outbox grava um aviso por sorteio e destinatário e reaproveita as regras de
voto. O dispatcher revalida sorteio ativo, votação aberta e elegibilidade
antes da entrega. O prazo operacional já existente da sessão continua valendo
para entrega. A votação não ganha prazo próprio.
