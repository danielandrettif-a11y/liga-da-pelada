# Categoria por pelada — auditoria de 7/12/2026

Estado: implementada na migration 391 e nos caminhos de leitura e gravação da aplicação. A migration 390 remove o bloqueio de criação para contas da comunidade.

## Situação confirmada

`players.member_category` e `players.is_selectable` são globais. Uma conta administradora do Copa Mm está como `supporter` e indisponível; outra está como `player`. A função `create_league_for_user` rejeitava a primeira. A migration 390 passa a exigir autenticação e vínculo com um perfil, sem exigir categoria competitiva.

A consulta de pg_proc em homologação encontrou 61 funções públicas que leem member_category. Nem todas são fluxos ativos: há versões legadas de funções de Cartola. É necessário distinguir funções chamadas e legadas antes de substituí-las.

## Caminhos que precisam de alteração coordenada

- Adicionar categoria e disponibilidade no vínculo `league_members`, copiar o estado atual e definir o comportamento de novos vínculos e reentradas.
- Ler e gravar o vínculo no catálogo, edição administrativa e edição do próprio perfil, tanto na API modular quanto no fallback Supabase. Pontos centrais: pg-player-catalog-repository, pg-player-management-repository, pg-player-profile-repository e src/lib/actions/players.ts.
- Rever convites, pedidos de entrada, fusão de convidados e criação de grupos. `add_account_to_league`, `join_open_league`, `review_league_membership`, `link_tournament_guest` e funções de merge ainda consultam a categoria global.
- Rever elegibilidade: convocações, pré-listas, rascunho dos times, reservas, substituições, sorteio por estrelas e partidas. O filtro visual não substitui validação no servidor e no banco.
- Rever classificação, Cartola, cartas, passe da temporada, conquistas e perfil rápido. Há consultas diretas a players além das consultas ao catálogo.
- Preservar nomes, fotos, conta e histórico por identidade global; categoria de vínculo não deve atualizar outros grupos.

## Critérios de aceitação

1. Mesmo perfil oficial em A e torcedor em B, sem duplicar conta.
2. Alterar B não modifica A, seu histórico nem suas avaliações.
3. Torcedor em B não entra em convocação, pré-lista, sorteio ou partida de B, inclusive por chamada direta.
4. Perfil continua elegível em A.
5. Convites, reentrada, promoção de convidado e vínculo com conta mantêm as categorias de outros grupos.
6. APIs modulares e fallback retornam a mesma categoria no mesmo grupo.
7. Ranking, cartas e Cartola usam o vínculo correto.

## Verificação concluída

`supabase/tests/league_member_categories.sql`: teste com papel authenticated e rollback. Verifica categoria independente em duas peladas, restauração para jogador, preservação da identidade global e bloqueio de convocação e avaliação por estrelas no grupo onde o perfil é torcedor.

`supabase/tests/community_league_creator.sql`: execução transacional em homologação. Criou dois torneios distintos para uma conta torcedora, verificou os dois vínculos de ADM, preservou a categoria global e rejeitou criação sem autenticação. ROLLBACK desfez todos os dados de teste.
