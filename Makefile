.PHONY: check fmt build-frontend run start

check:
	cd backend && uv run ruff check . && uv run ruff format --check . && uv run mypy && uv run pytest
	cd frontend && npm run lint && npm run typecheck && npm test -- --run && npm run build

fmt:
	cd backend && uv run ruff check --fix . && uv run ruff format .
	cd frontend && npm run format

build-frontend:
	cd frontend && npm run build

# Serves the API and the last frontend build. Extra flags go in ARGS: make run ARGS=--fake
run:
	cd backend && uv run python -m smarthouse $(ARGS)

# Builds the frontend first, then runs the app.
start: build-frontend
	$(MAKE) run
