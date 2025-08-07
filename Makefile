THIS_FILE := $(lastword $(MAKEFILE_LIST))

.PHONY: start
start:
	( cd mcp-websearch && npm install )

	echo "SEARXNG_SECRET=$$(openssl rand -hex 32)" > .env

	docker compose build --no-cache
	docker compose up -d
	docker logs mcp-websearch --tail=100
