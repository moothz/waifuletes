# Observabilidade (OpenTelemetry)

O waifuletes exporta **traces** e **métricas** via OTLP/HTTP para o stack de observabilidade do
ecossistema Ravena. A telemetria é **opcional** e fica **desligada por padrão**.

## Como ligar

1. Suba o backend (uma vez, no host), que fica no repositório da ravena:
   ```bash
   cd ravena-ai && docker compose -f observability/docker-compose.yml up -d
   ```
   Antes, crie `ravena-ai/observability/.env` a partir do `.env.example` (senha do Grafana e, no Linux, `OTEL_BIND_ADDR=172.17.0.1`).
   Leia "Segurança" no `OBSERVABILITY.md` da ravena-ai: os traces têm o ID do usuário e a stack não pode ficar exposta.
   Collector OTLP/HTTP em `:4318` (o gRPC `:4317` não é publicado; o exporter do waifuletes é `otlp-proto` via HTTP), Jaeger em http://localhost:16686, Grafana em http://localhost:3001.
2. No `.env` deste repo (o `docker-compose.yml` já usa `env_file: .env`, nada a mudar no compose):
   ```env
   OTEL_EXPORTER_OTLP_ENDPOINT=http://host.docker.internal:4318
   OTEL_SERVICE_NAME=waifuletes
   ```
3. `docker compose up -d --build api` (reconstrói a imagem com o código da telemetria e recria só o container da API). No log aparece
   `[otel] telemetria ligada -> http://host.docker.internal:4318`.

Para desligar: remova `OTEL_EXPORTER_OTLP_ENDPOINT` ou defina `OTEL_SDK_DISABLED=true`.

### Versão do código na imagem (`GIT_SHA`)

`GET /internal/economy/params` devolve `version` com o commit da imagem, que a ravena guarda junto de cada
mudança de balanceamento detectada. Passe o commit no build (sem ele o build funciona e `version` vem `null`):
```bash
GIT_SHA=$(git rev-parse --short HEAD) docker compose build api && docker compose up -d api
```

## Variáveis

| Variável | Padrão | Efeito |
|---|---|---|
| `OTEL_EXPORTER_OTLP_ENDPOINT` | vazio | Liga a telemetria. Sem ela (ou sem `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT`) nada do SDK é carregado. |
| `OTEL_SDK_DISABLED` | vazio | `true` desliga mesmo com endpoint. |
| `OTEL_SERVICE_NAME` | `waifuletes` | `service.name` dos spans. |
| `OTEL_LOG_LEVEL` | `error` | Log interno do SDK (erros de export aparecem aqui). |
| `OTEL_METRIC_EXPORT_INTERVAL` | `30000` | Intervalo de export de métricas (ms). |
| `OTEL_DEPLOYMENT_ENVIRONMENT` | `NODE_ENV` | `deployment.environment.name`. |

## Como funciona

- `api/src/instrumentation.ts` é carregado antes do servidor (`node --import ./dist/instrumentation.js dist/server.js`,
  no `CMD` do Dockerfile e no `npm start`). Se a telemetria estiver desligada, o arquivo não importa nada;
  `@opentelemetry/api` (usado pelos helpers) devolve tracer no-op.
- Falha ao iniciar o SDK só gera `console.warn`; a API sobe normalmente.
- Collector fora do ar não trava nem atrasa requests: export é assíncrono (fila de 4096 spans, descarta quando cheia,
  timeout de 10 s); os erros aparecem só no log do SDK, numa linha curta sem stack (ex.:
  `[otel] ECONNREFUSED connect ECONNREFUSED ...`) e no máximo 1 vez por minuto por tipo de mensagem.
- Instrumentação automática: HTTP de entrada (com `http.route` parametrizado), `fetch` de saída (undici, com
  propagação W3C `traceparent` para ravena-ai/jardim), Fastify (`@fastify/otel`: span `request`, `handler` e hook
  `preHandler`), ioredis, logs do pino com `trace_id`/`span_id`, métricas de runtime (event loop, GC, heap).
- Prisma: spans manuais `prisma {Model}.{operação}` via `$extends` (ver Limitações).
- Ignorados: `/health*`, `/favicon`, estáticos (`/media/`, `/css/`, `/js/`, `/vendor/`, `/assets/`, `/docs`).
- Helpers de spans de negócio em `api/src/telemetry.ts` (`withSpan`, `withBusinessSpan`, `setAttrs`, `addEvent`,
  `recordError`, `userIdAttr`, `chatIdAttr`, `setRequestAttrs`).

## Privacidade

- Usuário e grupo entram como ID (telefone/ID da plataforma) em `waifu.user.id` / `waifu.group.id`, para poder
  investigar um caso. Usuário via `userIdAttr` (corta no primeiro `@` e no primeiro `:`, igual à ravena-ai); grupo via
  `chatIdAttr`, com o ID completo. Mercado também grava `waifu.buyer.id`/`waifu.seller.id`.
  Por isso a stack de observabilidade só pode ficar acessível no próprio host.
- Hook global `preValidation` (server.ts) grava os IDs de `userId`/`groupId` (params, corpo ou query) no span
  SERVER e no `request` de toda rota, inclusive as sem span de negócio.
- Nunca em spans: nome, texto de sugestão/motivo, prompt/resposta de LLM, chaves do Redis, segredos, headers.
- Redis grava só o nome do comando (`db.query.text = "get"`); chaves carregam token de sessão e userId.
- Prisma não grava args nem SQL.
- URLs (`api/src/telemetryUrl.ts`, aplicado por um SpanProcessor antes do export):
  - servidor: `url.path` = `http.route` (ex.: `/user/:userId/cooldowns`); sem rota (404) só o 1º segmento literal
    fica, o resto vira `{id}`. `url.query` por allowlist (`limit`, `page`, `sort`, `rarity`, `gender`, `status`, ...);
    os demais (`search`, `series`, `tag`, `userId`, `token`, `publicId`, ...) viram `REDACTED`;
  - cliente (fetch para ravena/JDS/Hub/Telegram/LLM): `url.full` = origem + caminho com todo segmento que não seja
    literal conhecido trocado por `{id}` (ex.: `/api/market/user-inventory/{id}`), sem query; token do bot do
    Telegram vira `/bot{token}`.
  O collector aplica máscara equivalente como segunda camada.
- Exceções de 4xx (`DomainError`, validação do Fastify, qualquer `statusCode` < 500) gravadas pelo `@fastify/otel`
  ficam só com `exception.type` = código (ex.: `COLLECTION_NOT_FOUND`); mensagem e stack (que carregam input do
  usuário) não são gravadas. Erros ≥ 500 continuam com mensagem e stack.
- Nome de personagem não é PII, mas é alta cardinalidade: não vira atributo.

## Spans de negócio

Atributos comuns aos 3 serviços: `app.outcome` = `ok | rejected | error` e `app.reject.reason` (enum curto, ex.:
`cooldown_active`, `claim_cooldown_active`, `insufficient_zinthos`). Rejeição de negócio (`DomainError` < 500 ou
`{ success: false, error.code }`) **não** marca status ERROR; exceção inesperada marca ERROR + `error.type` + exceção.
No `setErrorHandler`, respostas ≥ 500 marcam o span ativo como erro.

O span do handler sai como `handler - <rota>` (ex.: `handler - /roll`; `lifecycleHook` do `@fastify/otel`), não `handler - handler`.

Status dos spans do `@fastify/otel` (`request`, `handler - *`, `preHandler - *`): o plugin marca ERROR em todo erro
lançado, inclusive 4xx de negócio. O SpanProcessor de normalização (`instrumentation.ts`) devolve para UNSET quando o
status HTTP (ou o `statusCode` do erro, no `handler`) é < 500, e remove `http.response.status_code` do span interno
`request` nos 4xx (o Jaeger deriva ERROR de spans INTERNAL com código 4xx; o código continua no span SERVER
`POST /rota`). 5xx continuam ERROR.

| Span | Atributos | Eventos |
|---|---|---|
| `roll` (filhos: `roll cooldown.consume`/`cooldown.check`, `roll context.load`, `roll pool.select` — filtragem + pesos + sorteio em CPU sobre o pool em memória, com `waifu.roll.candidates`/`special_candidates` —, `roll candidate.load` — inclui JIT do Hub —, `roll wishlist.group`, `roll claim.process`, `roll reward.apply` — filhos `.begin`/`.write`/`.commit` da transação via `withTxSpans` —, `roll daily_limit.check`) | `waifu.pool.size`, `waifu.pool.source` (memory/db/hub), `waifu.roll.rarity`, `waifu.roll.special`, `waifu.roll.jit_fetch`, `waifu.roll.free`, `waifu.roll.gender_filter`, `waifu.roll.excluded_count`, `waifu.roll.key_capped`, `waifu.roll.married_refunded`, `waifu.roll.soulmate_bonus_rolls`, `waifu.roll.legendary_pity_weeks`, `waifu.roll.legendary_pity_multiplier`, `waifu.roll.effective_leg_cap`, `waifu.roll.streak`, `waifu.roll.streak_multiplier`, `waifu.roll.pool_remaining`, `waifu.roll.pool_exhausted` | `cooldown.consumed`, `cooldown.blocked`, `pool.loaded`, `cooldown.refunded`, `roll.soulmate_bonus` |
| `pity weekly.evaluate` (avaliação semanal de pity na segunda-feira 04:00 BRT) | `waifu.pity.skipped`, `waifu.pity.skip_reason`, `waifu.pity.users_incremented`, `waifu.pity.investments_incremented` | — |
| `waifinder roll` (envolve `roll` + reserva/estorno na Ravena) | `waifu.user.id`, `waifu.roll.gender_filter`, `waifu.waifinder.farm_reserved`, `waifu.waifinder.total_rolls` | — |
| `waifinder marry` (envolve `marry`) | `waifu.user.id` | — |
| `pool load` | `waifu.pool.size`, `waifu.pool.source` (no startup é raiz de trace próprio) | — |
| `marry` | `waifu.character.rarity`, `waifu.claim.lock_acquired` | `claim.lock_acquired`, `cooldown.rollback`, `claim.conflict` (`waifu.claim.conflict_code` = P2002/P2034/already_claimed), `tx.commit`, `collection.auto_assigned` (personagem entrou em coleção por regra de série) |
| `divorce` | `waifu.character.rarity`, `waifu.divorce.soulmate`, `waifu.divorce.daily_number`, `waifu.divorce.soft_limit_applied`, `waifu.divorce.rank_multiplier`, `waifu.divorce.rarity_position`/`rarity_total`; filho `divorce rank.lookup` (contagem da posição na raridade) | `tx.commit` |
| `divorce report_compensation` | Compensação ao dono quando o admin aprova denúncia de remoção (`DELETE_CHARACTER`): `waifu.divorce.report_compensated` (false = ninguém casado), `waifu.user.id` do dono, `waifu.character.rarity`, `waifu.divorce.soulmate`, `waifu.divorce.rank_multiplier`, `waifu.divorce.self_reported`, `waifu.divorce.compensation_multiplier`, `waifu.divorce.base_value` (divórcio cheio), `waifu.kakera.amount`; filho `divorce rank.lookup` | `tx.commit` |
| `user erase` | Apaga o usuário a pedido da ravena (apagar tudo do hub): `waifu.user.id`, `waifu.user.erased` (false = não existia), `waifu.user.freed_marriages` (personagens que voltaram a ficar livres, sem reembolso) | `tx.commit` |
| `user delete account` | Deleção de conta pelo próprio usuário ou admin com auditoria em `account_deletions`: `waifu.user.id`, `waifu.user.deleted`, `waifu.user.freed_marriages` | `tx.commit` |
| `user move` | Passa tudo de um id para outro (conta principal escolhida no hub): `waifu.user.id` do destino, `waifu.user.moved` (false = origem não existia), `waifu.user.replaced` (o destino tinha dados e foram apagados antes), `waifu.user.freed_marriages` | `tx.commit` |
| `divorce report_investment_refund` | Reembolso de cotas com bônus (+5%) quando um personagem é removido por denúncia (`DELETE_CHARACTER`): `waifu.divorce.investments_refunded_count`, `waifu.divorce.investment_refund_rate`, `waifu.kakera.amount` | `tx.commit` |
| `market offer.accept` | `waifu.market.external_items`, `waifu.market.compensated`, `waifu.market.zinthos` e `waifu.market.spread_fee` (taxa de 5% queimada). Itens estéticos ofertados (bordas/planos de fundo) saem do inventário do comprador e entram no vendedor na mesma transação, sem compensação externa | `lock.acquired`, `transfer.request`, `transfer.failed`, `tx.rollback`, `tx.commit`, `compensation.started/ok/failed` |
| `market offer.create` / `market offer.revert` | outcome; em `offer.create`, `waifu.market.offered_shop_items` (quantidade de itens estéticos ofertados na proposta) | (chamada à ravena aparece como span CLIENT filho) |
| `market listing.moderate` (moderação por LLM em background do `interest` dos classificados, pós-publicação) | `waifu.user.id`, `waifu.moderation.category` (só quando mascara a descrição). Sem texto do anúncio, motivo ou prompt/resposta de LLM no span | — |
| `market offer.list` | `waifu.user.id` (vendedor listando ofertas de um anúncio, enriquecidas com as chaves de cada waifu ofertada no harém do comprador) | — |
| `covet covet` / `covet seen` / `covet ignore` (cobiçar personagem casado; dono marca todas as cobiçadas como vistas ou ignora uma, notificando quem cobiçou) | `waifu.user.id` (cobiçador em `covet covet`, dono em `covet seen`/`covet ignore`), `waifu.covet.rejected` (`already_seen`/`ignored_cooldown` em recusas de re-cobiça), `waifu.covet.seen_notified` (cobiçadores avisados), `waifu.covet.ignored` | — |
| `market invest` | `waifu.user.id`, `waifu.group.id`, `waifu.market.is_owner`, `waifu.market.shares_bought`, `waifu.market.harem_extra_keys`, `waifu.market.key_earned`, `waifu.market.became_soulmate` | — |
| `market withdraw` | `waifu.user.id`, `waifu.market.shares_withdrawn`, `waifu.market.refund_rate`, `waifu.market.is_owner` | — |
| `suggestion submit` | `waifu.suggestion.type`, `waifu.upload.bytes` | — |
| `panel harem list` / `panel wishlist list` / `panel public harem list` (`GET /api/web/user/:publicId/harem`, `/wishlist` e `/public-harem`: harém/wishlist paginado ou enxuto carregado em background pós-first-paint) | `waifu.user.id`, `waifu.harem.total`, `waifu.harem.page_size` / `waifu.wishlist.total`, `waifu.wishlist.page_size` | — |
| `suggestion approve` / `suggestion approve.batch` | `waifu.suggestion.type` / `waifu.suggestion.batch_size` | — |
| `suggestion accept-as-gallery` (`POST /api/admin/suggestions/:id/accept-as-gallery`: aceita foto de casamento como foto de galeria do personagem) | `waifu.suggestion.type` | — |
| `suggestion restore` / `suggestion undo` / `suggestion restore_deleted` (`POST /api/admin/suggestions/:id/{restore,undo,restore-deleted}`: restaurar recusada, desfazer aprovada e reativar personagem excluído) | — | — |
| `suggestion cancel` (`DELETE /api/web/user/:publicId/suggestions/:suggestionId`: cancelamento de sugestão pendente pelo próprio usuário) | `waifu.user.id` | — |
| `ai_advisor` | `gen_ai.operation.name=chat`, `gen_ai.provider.name=vllm`, `gen_ai.request.model`, `gen_ai.response.model`, `gen_ai.usage.input_tokens/output_tokens`, `waifu.ai.llm_calls`, `waifu.ai.tool_calls`, `waifu.ai.retry`, `waifu.ai.finish_reason` | — |
| `ai_advisor lookup` | `waifu.ai.cache` (hit/miss), `waifu.ai.refresh` | — |
| `hosting_fee run` | `waifu.hosting.dry_run`, `force`, `retroactive`, `users_evaluated`, `users_charged`, `users_with_overload` (jogadores com harém acima do limite da Taxa de Sobrelotação), `already_charged`, `failed_users`, `waifus_confiscated` (disparado às 04:00 BRT ou via `/admin/daily-hosting-fee`) | — |
| `admin harems list` / `admin harems summary` (aba Harems do `/admin`: visão geral dos haréns e das taxas de hospedagem) | `waifu.harems.total` (haréns na resposta/resumo), `waifu.harems.overload` (haréns acima do limite da Taxa de Sobrelotação) | — |
| `inactivity projection` | `waifu.inactivity.users_evaluated`, `waifu.inactivity.users_projected`, `waifu.inactivity.searched` (busca por nome/id ativa) | — |
| `rank recalculate` | `waifu.rank.updated_count` (recálculo em lote de `popularityScore`, `waifuRank` e `rarity_rank` via scheduler diário ou `/admin/waifu-ranks/recalculate`) | — |
| `mudae rank_sync` (filho: `mudae rank_sync.flush_batch`) | `waifu.mudae_sync.mode`, `dry_run`, `only_missing`, `update_rarity`, `pages_processed`, `matched_count`, `ranks_updated`, `rarities_changed`, `targeted_checked`, `targeted_found`, `errors_count` | `mudae.scan.end_of_results`, `mudae.scan.aborted_errors`, `mudae.targeted.aborted_errors` |
| `character list by price` (catálogo ordenado por preço de mercado: `GET /characters?sort=price-asc\|price-desc`) | `waifu.character.sort` (price-asc/price-desc), `waifu.character.result_count` (total que satisfaz os filtros), `waifu.character.page_count` (itens na página atual) | — |
| `character market price map` (mapa characterId → preço de mercado de todos os ativos não míticos, com cache em memória de 60s + deduplicação single-flight) | `waifu.character.result_count` (personagens precificados no mapa), `waifu.pricing_map.cache` (`hit`/`stale_hit`/`coalesced`/`miss`/`bypass`) | — |
| `panel harem prices` (`GET /api/web/user/:publicId/harem/prices`: preços de mercado do harém do dono, usado pelo painel para ordenar por preço) | `waifu.user.id`, `waifu.harem.total` (entradas no harém), `waifu.harem.priced_count` (entradas com preço de mercado) | — |
| `character like` | `waifu.user.id`, `waifu.like.shadow_ignored` (true quando o like foi ignorado silenciosamente por limite por IP ou por conta), `waifu.like.account_capped` (true quando a conta excedeu o teto definitivo de likes em um personagem, `LIKE_USER_CHARACTER_LIFETIME_LIMIT`) | — |
| `economy summary` | `GET /internal/economy/summary` (resumo da economia para o painel da Ravena): `waifu.economy.window_ms`, `waifu.economy.full_history` (from=0), `waifu.economy.received`, `waifu.economy.balances`, `waifu.economy.flow_rows`, `waifu.economy.soulmate_divorces`, `waifu.economy.holders`. Sem ID de jogador; janela inválida = rejeição `INVALID_WINDOW`; outro resumo em andamento = rejeição `ECONOMY_BUSY` | — |
| `economy players` | `GET /internal/economy/players` (recorte por jogador, janela de até 8 dias): `waifu.economy.window_ms`, `waifu.economy.page_limit`, `waifu.economy.cursor` (se veio cursor), `waifu.economy.players`, `waifu.economy.flow_rows`, `waifu.economy.has_more`. Sem ID de jogador no span; outro recorte em andamento = rejeição `ECONOMY_BUSY` | — |
| `leaderboard zinthos_earned` (filho: `leaderboard zinthos_earned.query` em cache miss) | `GET /leaderboard/zinthos-earned` (rankings de Zinthos ganhos 7d/all com cache de 2h): `waifu.leaderboard.period` (`7d`/`all`), `waifu.leaderboard.limit`, `waifu.leaderboard.searched`, `waifu.leaderboard.cache` (`hit`/`miss`), `waifu.leaderboard.results` | — |
| `economy params` | `GET /internal/economy/params` (parâmetros de balanceamento para o painel da Ravena): `waifu.economy.params` (quantos parâmetros a rota devolveu). Sem ID de jogador | — |
| `chat message.send` / `chat request.accept` / `chat thread.close` / `chat block.set` / `chat block.remove` / `chat public.send` / `chat public.delete` / `chat public.admin_delete` (chat do site: privados com solicitação e sala pública) | `waifu.user.id`, `waifu.chat.kind` (text/listing), `waifu.chat.state` (none/pending_out/pending_in/active), `waifu.chat.mentions` (marcações na mensagem), `waifu.chat.request_created`, `waifu.chat.closed`. Sem texto, nome ou ID de conversa no span | — |
| `notification mute.set` (mutar/desmutar um tipo de notificação no site; tipo mutado nasce lido) | `waifu.user.id`, `waifu.notification.type`, `waifu.notification.muted`, `waifu.notification.muted_count` (tipos mutados depois da mudança), `waifu.notification.marked_read` (não lidas daquele tipo marcadas como lidas ao mutar) | — |
| `kakera daily` (resgate diário: base + sequência + wishlist + bônus da hospedagem) | `waifu.user.id`, `waifu.group.id`, `waifu.daily.streak`, `waifu.daily.amount`, `waifu.daily.hosting_bonus` (Zinthos do bônus atrelado à última taxa de hospedagem), `waifu.daily.hosting_bonus_percent` | — |
| `harem_message generate` (geração diária de mensagens dos personagens do harém via LLM + dossiê 360) | `waifu.user.id` (sem texto, nome ou prompt/resposta de LLM) | — |
| `web kakera daily` (resgate diário pelo painel web, `POST /api/web/user/:publicId/daily`; envolve o mesmo `KakeraService.claimDaily` da rota do bot) | `waifu.user.id`. Recusas esperadas via `app.outcome=rejected` (`daily_cooldown_active`) | — |
| `web user summary` (resumo do harém com o card do diário, via `GET /api/web/user/:publicId/summary`) | `waifu.daily.claimed_today` (resgate de hoje já feito no ciclo), `waifu.daily.projection_streak` (sequência do próximo resgate), `waifu.daily.projection_amount` (valor central estimado do próximo resgate), `waifu.pity.legendary_weeks` (semanas de pity por falta de lendário), `waifu.pity.cota_items` (cotas de investimento com pity ativo) | — |
| `chat mentions.catalog` (busca de @personagem no catálogo, dentro de `GET /chats/mentions`) | — | — |
| `chat report.create` / `chat report.resolve` / `chat moderation.block` / `chat moderation.unblock` (moderação da denúncia de mensagem: fila do `/admin` e botões do Telegram) | `waifu.user.id` (denunciante na criação; autor na punição), `waifu.chat.report_reason` (spam/harassment/scam/inappropriate/other), `waifu.chat.report_open` (denúncias abertas naquela mensagem), `waifu.chat.report_duplicated` (1 se o mesmo jogador denunciou de novo), `waifu.chat.report_action` (delete/block/dismiss), `waifu.chat.report_message_gone` (a mensagem já tinha saído do chat ao decidir, por bloqueio, cancelamento ou exclusão pelo autor), `waifu.chat.block_duration` (24h/7d/30d/forever), `waifu.chat.block_removed` (chaves apagadas). Nunca o texto da mensagem nem nome de ninguém no span | — |
| `chat telegram.callback` (webhook do Telegram processando clique em botão inline de moderação) | `waifu.telegram.update` (callback_query) | — |
| `labels list` / `labels create` / `labels update` / `labels remove` / `labels assign` / `labels unassign` / `labels search-users` (etiquetas do site, aba Comunidade: até 20 etiquetas próprias aplicadas a outros jogadores) | `waifu.user.id` (dono), `waifu.labels.count` (etiquetas do dono), `waifu.labels.assignments` (jogadores etiquetados), `waifu.labels.search_results` (achados na busca). Recusas esperadas via `app.outcome=rejected`: `label_limit`, `label_duplicate_name`, `label_not_found`, `label_target_not_found`. Nunca o nome da etiqueta nem o nome do jogador etiquetado no span | — |
| `collection summaries` (resumo leve das coleções para o painel web, via `GET /api/web/user/:publicId`) | `waifu.user.id`, `waifu.collection.count` (coleções devolvidas) | — |
| `collection list` (lista de coleções com personagens, via `GET /user/:userId/collections`) | `waifu.user.id`, `waifu.collection.filtered` (true quando a chamada veio com filtro de personagem: `q`, `rarity`, `gender` ou `favorite`). Nunca o texto do filtro no span | — |
| `collection rules set` (define/limpa palavras-chave de série de uma coleção, via `PATCH /user/:userId/collections/:collectionId/rules`; aplica retroativamente ao harém) | `waifu.user.id`, `waifu.collection.keywords_count`, `waifu.collection.retroactive_added` (personagens que entraram na pasta na hora). Nunca o texto das palavras-chave no span | — |
| `collection auto assign` (alocação automática pós-casamento quando a série do personagem casa com a regra de alguma coleção; best-effort, chamado por `marry`, `adminMarry`, `roll` (casamento instantâneo por cota) e `market invest` (casamento por 4 cotas)) | `waifu.user.id`, `waifu.collection.auto_assigned` | — |
| `collection highlight toggle` (alterna destaque 💫 de um personagem dentro da pasta atual, independente do favorito global, via `POST /api/web/user/:publicId/collections/:collectionId/highlight`) | `waifu.user.id`, `waifu.collection.highlighted` | — |
| `collection characters reorder` (persiste ordenação manual dos personagens dentro de uma pasta via `PUT /api/web/user/:publicId/collections/:collectionId/order`) | `waifu.user.id`, `waifu.collection.ordered_count` | — |
| `shop list` / `shop inventory` | `waifu.user.id`, `waifu.shop.items_count`, `waifu.shop.inventory_items` | — |
| `shop buy` (filho: `shop buy tx`) | `waifu.user.id`, `waifu.shop.item_id`, `waifu.shop.category`, `waifu.shop.quantity`, `waifu.shop.cost` | — |
| `shop use_consumable` (filhos: `shop use_rolls tx`, `shop use_sands tx`, `shop use_upgrade_rarity tx`, `shop use_add_key tx`) | `waifu.user.id`, `waifu.shop.item_id`, `waifu.shop.rolls_added`, `waifu.character.from_rarity`, `waifu.character.to_rarity`, `waifu.character.max_keys` | — |
| `shop equip_background` / `shop equip_collection_background` / `shop equip_border` (filho: `shop equip_border tx`) | `waifu.user.id`, `waifu.shop.item_id` | — |
| `shop toggle_border_ornament` (oculta/mostra enfeite da borda equipada via `POST /api/web/user/shop/border-ornament`) | `waifu.user.id`, `waifu.shop.border_ornament_hide` | — |
| `shop grant_external` (filho: `shop grant_external tx`) | `waifu.user.id`, `waifu.shop.item_id`, `waifu.shop.quantity`, `waifu.shop.source` | — |
| `mythic transcend` (troca 1 slot mítico por rank lendário em `POST /api/web/user/:publicId/transcend`) | `waifu.user.id`, `waifu.character.rarity` (raridade antes da transcendência), `waifu.mythic.remaining_slots` (slots livres após o débito); recusas esperadas via `app.outcome=rejected` (`no_mythic_slots`, `harem_character_not_found`, `mythic_not_allowed`, `already_legendary`, `invalid_confirmation`, `unauthorized`) | — |

Falha da compensação do mercado (estorno externo não devolvido) sempre marca o span como ERROR
(`error.type=compensation_failed`): exige conferência manual.

## Consultas prontas no Jaeger (http://localhost:16686)

Service `waifuletes`, campo **Tags**:
- Rolls lentos: operação `roll`, *Min Duration* `200ms`.
- Rolls que carregaram o pool: `waifu.pool.source=db`.
- Mercado com compensação: operação `market offer.accept`, tags `waifu.market.compensated=true`.
- Erros reais (não rejeições): `app.outcome=error` ou `error=true`.
- Rejeições por motivo: `app.reject.reason=claim_cooldown_active`.
- Conselheiro de IA sem cache: `waifu.ai.cache=miss`.
- Todos os traces de um usuário: `waifu.user.id=5511999999999` (mesmo valor de `ravena.user.id` na ravena-ai).
- Rota HTTP: `http.route=/roll`.

Pelos logs: `docker logs waifuletes-api | grep <trace_id>` (linhas do pino carregam `trace_id`/`span_id`).

API do Jaeger 2.23 (a `/api/traces` legada não existe):
```bash
curl "localhost:16686/api/v3/traces?query.service_name=waifuletes&query.operation_name=roll&query.start_time_min=2026-11-14T00:00:00Z&query.start_time_max=2026-11-15T00:00:00Z"
```

## Limitações

- **Prisma**: `@prisma/instrumentation@5.22` depende do `sdk-trace-base` 1.x e derruba o processo com o SDK 2.x
  (`parentTracer.getSpanLimits is not a function`). Por isso não usamos o pacote nem `previewFeatures = ["tracing"]`;
  os spans `prisma {Model}.{op}` medem a chamada do client (inclui fila do pool de conexões), sem separar
  serialização/engine/SQL. `$queryRaw`/`$executeRaw` aparecem como `prisma $queryRaw`. Subir o Prisma resolve.
- O SDK está fixado na linha 0.223 / `@fastify/otel` 0.21.4 porque as versões novas exigem Node ≥ 22.15 (a imagem é Node 20).
- Overhead medido (200 requests sequenciais, local): rota barata `GET /user/:userId/cooldowns` ~+0,7 ms no p50 e
  ~+2,5 ms no p95 (gera ~10 spans de Redis por request); `POST /roll` sem diferença mensurável (variação do ruído).
- `pool load` disparado no startup é um trace raiz isolado (não há request pai).
- Métricas de negócio vêm do spanmetrics do collector (RED por span), não de contadores no app.
- Redis: `get`/`ttl` são ~metade dos spans. O `@opentelemetry/instrumentation-ioredis` 0.71 não tem opção para
  pular comandos de pipeline/multi (só prefixa o nome); o corte fica no collector (`filter/fast-redis`, spans Redis
  < 1 ms).
