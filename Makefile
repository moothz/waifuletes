.PHONY: help up up-api up-all down build restart-api ps logs logs-api shell-api shell-db dump import dump-media import-media sync-remote

export DOCKER_BUILDKIT=1
export COMPOSE_DOCKER_CLI_BUILD=1

GIT_SHA := $(shell git rev-parse --short HEAD 2>/dev/null)
export GIT_SHA

help:
	@echo "Waifuletes — Atalhos Make"
	@echo ""
	@echo "Docker"
	@echo "  make up            - Atualização rápida da API (build incremental, sem recriar o banco e o redis)"
	@echo "  make up-api        - O mesmo que 'make up'"
	@echo "  make up-all        - Constrói e sobe todos os serviços"
	@echo "  make down          - Para e remove os containers"
	@echo "  make build         - Só constrói a imagem da API"
	@echo "  make restart-api   - Reinicia a API sem rebuild (não aplica mudança de código)"
	@echo "  make ps            - Status dos containers"
	@echo "  make logs          - Logs de todos os serviços"
	@echo "  make logs-api      - Logs só da API"
	@echo "  make shell-api     - Shell dentro do container da API"
	@echo "  make shell-db      - psql no PostgreSQL"
	@echo ""
	@echo "Catálogo e mídias"
	@echo "  make dump          - Exporta apenas a tabela 'characters' em backups/characters-dump.sql.gz (~13 MB)"
	@echo "  make import        - Restaura backups/characters-dump.sql.gz no banco PostgreSQL local"
	@echo "  make dump-media    - Empacota mídias de media/characters em backups/characters-media.tar.gz (~34 GB)"
	@echo "  make import-media  - Extrai backups/characters-media.tar.gz na pasta media/"
	@echo "  make sync-remote   - Sincroniza metadados crus diretamente via HTTP do Hub (UPSTREAM_API_URL)"

up:
	docker compose up -d postgres redis
	docker compose up -d --build --no-deps api
	@echo "✅ API no ar com o commit $(GIT_SHA)"

up-api: up

up-all:
	docker compose up -d --build

down:
	docker compose down

build:
	docker compose build api

restart-api:
	docker compose restart api

ps:
	docker compose ps

logs:
	docker compose logs -f --tail 100

logs-api:
	docker compose logs -f --tail 100 api

shell-api:
	docker compose exec -it api sh

shell-db:
	docker compose exec -it postgres psql -U $${POSTGRES_USER:-waifuletes} -d $${POSTGRES_DB:-waifuletes}

dump:
	@mkdir -p backups
	@echo "📦 Exportando tabela 'characters' (sem dados de usuários ou casamentos)..."
	docker exec waifuletes-db pg_dump -U $${POSTGRES_USER:-waifuletes} -d $${POSTGRES_DB:-waifuletes} \
		--data-only \
		--table=characters \
		| gzip > backups/characters-dump.sql.gz
	@echo "✅ Dump concluído com sucesso em backups/characters-dump.sql.gz ($$(du -h backups/characters-dump.sql.gz | cut -f1))"

import:
	@if [ ! -f backups/characters-dump.sql.gz ]; then \
		echo "❌ Arquivo backups/characters-dump.sql.gz não encontrado!"; exit 1; \
	fi
	@echo "📥 Importando tabela 'characters' no PostgreSQL local..."
	gunzip -c backups/characters-dump.sql.gz | docker exec -i waifuletes-db psql -U $${POSTGRES_USER:-waifuletes} -d $${POSTGRES_DB:-waifuletes} -v ON_ERROR_STOP=1
	@echo "✅ Importação concluída com sucesso!"

dump-media:
	@mkdir -p backups
	@echo "🖼️ Empacotando pasta de mídias (isso pode levar alguns minutos)..."
	tar -czf backups/characters-media.tar.gz -C media characters
	@echo "✅ Mídias empacotadas em backups/characters-media.tar.gz ($$(du -h backups/characters-media.tar.gz | cut -f1))"

import-media:
	@if [ ! -f backups/characters-media.tar.gz ]; then \
		echo "❌ Arquivo backups/characters-media.tar.gz não encontrado!"; exit 1; \
	fi
	@echo "📥 Extraindo mídias para media/..."
	tar -xzf backups/characters-media.tar.gz -C media/
	@echo "✅ Mídias extraídas com sucesso!"

sync-remote:
	@echo "🌐 Sincronizando catálogo de personagens do Hub remoto..."
	node scripts/syncRemoteCatalog.js
