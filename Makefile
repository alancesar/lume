.PHONY: check fmt

check:
	cd backend && uv run ruff check . && uv run ruff format --check . && uv run mypy && uv run pytest

fmt:
	cd backend && uv run ruff check --fix . && uv run ruff format .
