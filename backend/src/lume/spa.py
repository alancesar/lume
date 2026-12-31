"""Serve the built SPA from the FastAPI app (PRD 01 section 2, ADR-02).

Rules, for GET and HEAD outside ``/api``:

* a real file inside the build dir is served (``FileResponse``): ``index.html``
  with ``Cache-Control: no-cache``, ``assets/*`` (Vite's hashed names) with
  ``public, max-age=31536000, immutable``, other files with no cache header (the
  ``ETag`` and ``Last-Modified`` of ``FileResponse`` apply);
* a path under ``assets/`` or whose last segment has a dot is a file request, so a
  missing one is a 404 and a broken deploy fails loudly instead of handing out
  ``index.html`` as JavaScript;
* any other path is a client-side route and gets ``index.html`` (no-cache).

Everything else keeps FastAPI's default JSON 404 ``{"detail": "Not Found"}``:
unknown ``/api`` paths (any method), other methods on SPA paths, paths that
resolve outside the build dir (``..``, encoded or not, absolute paths, symlinks
pointing out), and every path when there is no ``index.html`` in the build dir.
``index.html`` is looked up per request, so a build made after startup is
picked up and a missing build never breaks the API.

Why a 404 exception handler, not a route or a mount: the handler only runs after
the router found nothing, so it cannot shadow anything.

* ``app.mount("/", StaticFiles(...))`` matches every path fully, so it would win
  over a real route that only matched partially: ``PUT /api/health`` would stop
  answering 405, and unknown ``/api`` paths would need special casing in the mount.
* A ``GET /{path:path}`` catch-all route matches every path partially for other
  methods, so ``POST /api/unknown`` would turn from 404 into 405.
* Routes, ``/docs``, ``/redoc``, ``/openapi.json``, the SSE stream and the
  middlewares (the body limit) are untouched, and nothing is added to the schema.

The handler also sees 404s raised by real routes (``config not found``, ``lamp
not found``). They are all under ``/api``, which it passes straight to FastAPI's
``http_exception_handler``, so their bodies are unchanged.
"""

import logging
from pathlib import Path

from fastapi import FastAPI, Request
from fastapi.exception_handlers import http_exception_handler
from fastapi.responses import FileResponse, Response
from starlette.exceptions import HTTPException
from starlette.types import Scope

logger = logging.getLogger(__name__)

API_PREFIX = "/api"
ASSETS_DIR = "assets"
INDEX = "index.html"
NO_CACHE = "no-cache"
IMMUTABLE = "public, max-age=31536000, immutable"
SPA_METHODS = frozenset({"GET", "HEAD"})


def _target(root: Path, url_path: str) -> Path | None:
    """The resolved path for ``url_path`` if it stays inside ``root``, else ``None``."""
    try:
        base = root.resolve()
        candidate = (base / url_path.lstrip("/")).resolve()
    except (OSError, RuntimeError, ValueError):  # NUL bytes, symlink loops
        return None
    return candidate if candidate.is_relative_to(base) else None


def resolve_file(root: Path, url_path: str) -> Path | None:
    """The file ``url_path`` names inside ``root``; ``None`` if outside or not a file."""
    target = _target(root, url_path)
    try:
        return target if target is not None and target.is_file() else None
    except (OSError, ValueError):
        return None


def _app_path(scope: Scope) -> str:
    """``scope["path"]`` without the ``root_path`` (Starlette keeps it inside)."""
    path: str = scope["path"]
    root: str = scope.get("root_path", "")
    if root and path.startswith(root):
        path = path[len(root) :]
    return path or "/"


def _is_api(path: str) -> bool:
    return path == API_PREFIX or path.startswith(API_PREFIX + "/")


def _wants_file(path: str) -> bool:
    parts = path.strip("/").split("/")
    return parts[0] == ASSETS_DIR or "." in parts[-1]


def _headers(root: Path, file: Path) -> dict[str, str]:
    relative = file.relative_to(root.resolve())
    if relative == Path(INDEX):
        return {"Cache-Control": NO_CACHE}
    if relative.parts[0] == ASSETS_DIR:
        return {"Cache-Control": IMMUTABLE}
    return {}


def warn_if_missing_build(root: Path) -> None:
    """Warn at startup when the SPA build directory has no `index.html`."""
    if not (root / INDEX).is_file():
        logger.warning("no frontend build at %s; serving the API only", root)


def install_spa(app: FastAPI, root: Path) -> None:
    """Serve the build in ``root`` for paths the router does not know (rules above)."""

    async def spa_not_found(request: Request, exc: Exception) -> Response:
        assert isinstance(exc, HTTPException)
        path = _app_path(request.scope)
        index = resolve_file(root, INDEX)
        if request.method not in SPA_METHODS or _is_api(path) or index is None:
            return await http_exception_handler(request, exc)
        target = _target(root, path)
        if target is None:
            return await http_exception_handler(request, exc)
        file = resolve_file(root, path)
        if file is not None:
            return FileResponse(file, headers=_headers(root, file))
        if _wants_file(path):
            return await http_exception_handler(request, exc)
        return FileResponse(index, headers={"Cache-Control": NO_CACHE})

    app.add_exception_handler(404, spa_not_found)
