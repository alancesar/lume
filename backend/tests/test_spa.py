"""The built SPA served by `create_app(frontend_dist=...)` (PRD 01 section 2, ADR-02).

Every test builds its own tmp "dist"; the real `frontend/dist` is never read.
"""

import os
from pathlib import Path
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from smarthouse.config import ConfigStore
from smarthouse.drivers.fake import FakeDriver
from smarthouse.main import create_app
from smarthouse.spa import IMMUTABLE, NO_CACHE, resolve_file

INDEX = "<!doctype html><title>smarthouse</title>"
SCRIPT = "console.log('app')"
SECRET = "outside-the-build-dir"
NOT_FOUND = {"detail": "Not Found"}
YAML = """\
rooms:
  - id: living
    name: Living
    lamps:
      - id: ceiling
        name: Ceiling
        device: dev-a
"""


@pytest.fixture
def dist(tmp_path: Path) -> Path:
    root = tmp_path / "dist"
    (root / "assets").mkdir(parents=True)
    (root / "index.html").write_text(INDEX)
    (root / "assets" / "app-abc123.js").write_text(SCRIPT)
    (root / "robots.txt").write_text("User-agent: *\n")
    (tmp_path / "secret").write_text(SECRET)
    (tmp_path / "secret.txt").write_text(SECRET)
    return root


def make_app(tmp_path: Path, frontend_dist: Path | None, **kwargs: Any) -> FastAPI:
    driver = FakeDriver()
    driver.register("dev-a")
    return create_app(
        driver,
        ConfigStore(tmp_path / "config.yaml"),
        known_devices=driver.device_ids,
        frontend_dist=frontend_dist,
        **kwargs,
    )


@pytest.fixture
def client(tmp_path: Path, dist: Path) -> Any:
    with TestClient(make_app(tmp_path, dist)) as c:
        yield c


def assert_index(response: Any) -> None:
    assert response.status_code == 200
    assert response.text == INDEX
    assert response.headers["content-type"].startswith("text/html")
    assert response.headers["cache-control"] == NO_CACHE


# --- the build is served ---------------------------------------------------------------


def test_root_serves_index_without_caching(client: TestClient) -> None:
    assert_index(client.get("/"))


def test_index_html_by_name_is_not_cached_either(client: TestClient) -> None:
    assert_index(client.get("/index.html"))


def test_hashed_asset_is_served_with_its_content_type_and_long_cache(client: TestClient) -> None:
    response = client.get("/assets/app-abc123.js")
    assert response.status_code == 200
    assert response.text == SCRIPT
    assert "javascript" in response.headers["content-type"]
    assert response.headers["cache-control"] == IMMUTABLE


def test_other_root_files_are_served_without_a_cache_header(client: TestClient) -> None:
    response = client.get("/robots.txt")
    assert response.status_code == 200
    assert response.headers["content-type"].startswith("text/plain")
    assert "cache-control" not in response.headers


@pytest.mark.parametrize("path", ["/config", "/rooms/living", "/a/b/c/", "/onboarding?step=2"])
def test_deep_paths_without_a_dot_fall_back_to_index(client: TestClient, path: str) -> None:
    assert_index(client.get(path))


def test_head_works_for_index_and_assets(client: TestClient) -> None:
    index = client.head("/config")
    assert index.status_code == 200
    assert index.headers["cache-control"] == NO_CACHE
    assert index.content == b""
    asset = client.head("/assets/app-abc123.js")
    assert asset.status_code == 200
    assert asset.headers["cache-control"] == IMMUTABLE


# --- a broken deploy fails loudly ----------------------------------------------------------


@pytest.mark.parametrize(
    "path", ["/assets/missing.js", "/assets/nested/page", "/assets", "/missing.png", "/a/b.css"]
)
def test_missing_assets_and_dotted_paths_are_404_not_index(client: TestClient, path: str) -> None:
    response = client.get(path)
    assert response.status_code == 404
    assert response.json() == NOT_FOUND


@pytest.mark.parametrize("method", ["POST", "PUT", "PATCH", "DELETE"])
def test_other_methods_on_spa_paths_keep_the_default_json_404(
    client: TestClient, method: str
) -> None:
    for path in ("/", "/config", "/assets/app-abc123.js"):
        response = client.request(method, path)
        assert response.status_code == 404, (method, path)
        assert response.json() == NOT_FOUND


# --- the API and the docs win ----------------------------------------------------------------


@pytest.mark.parametrize("method", ["GET", "HEAD", "POST", "PUT", "DELETE"])
@pytest.mark.parametrize("path", ["/api", "/api/", "/api/nope", "/api/nope/deeper", "/api/x.js"])
def test_unknown_api_paths_stay_json_404(client: TestClient, method: str, path: str) -> None:
    response = client.request(method, path)
    assert response.status_code == 404
    assert response.headers["content-type"] == "application/json"
    if method != "HEAD":
        assert response.json() == NOT_FOUND


def test_api_routes_still_answer(client: TestClient) -> None:
    assert client.get("/api/health").json() == {"status": "ok"}


def test_wrong_method_on_a_real_route_stays_405(client: TestClient) -> None:
    assert client.put("/api/health").status_code == 405


def test_route_raised_404_keeps_its_body_for_missing_config(client: TestClient) -> None:
    response = client.get("/api/config")
    assert response.status_code == 404
    assert response.json() == {"detail": "config not found"}


def test_route_raised_404_keeps_its_body_for_an_unknown_lamp(tmp_path: Path, dist: Path) -> None:
    (tmp_path / "config.yaml").write_text(YAML)
    with TestClient(make_app(tmp_path, dist)) as client:
        response = client.post("/api/lamps/unknown/command", json={"power": True})
    assert response.status_code == 404
    assert response.json() == {"detail": "lamp not found"}


def test_docs_and_openapi_are_still_served(client: TestClient) -> None:
    docs = client.get("/docs")
    assert docs.status_code == 200
    assert "swagger" in docs.text.lower()
    assert client.get("/redoc").status_code == 200
    assert client.get("/openapi.json").json()["info"]["title"] == "Smarthouse"


def test_the_spa_handler_adds_nothing_to_the_openapi_schema(client: TestClient) -> None:
    paths = client.get("/openapi.json").json()["paths"]
    assert all(p.startswith("/api/") for p in paths)


def test_body_limit_still_applies_with_the_spa_enabled(client: TestClient) -> None:
    response = client.put("/api/config", json={"text": "x" * (64 * 1024 + 1)})
    assert response.status_code == 413


# --- no build ------------------------------------------------------------------------------


def test_without_a_build_dir_the_api_works_and_spa_paths_are_json_404(tmp_path: Path) -> None:
    with TestClient(make_app(tmp_path, None)) as client:
        assert client.get("/api/health").status_code == 200
        for path in ("/", "/config"):
            response = client.get(path)
            assert response.status_code == 404
            assert response.json() == NOT_FOUND


def test_a_build_dir_that_does_not_exist_does_not_break_startup(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    missing = tmp_path / "nope"
    with caplog.at_level("WARNING"), TestClient(make_app(tmp_path, missing)) as client:
        assert client.get("/api/health").status_code == 200
        assert client.get("/config").json() == NOT_FOUND
    assert str(missing) in caplog.text


def test_a_build_dir_without_index_serves_nothing(tmp_path: Path, dist: Path) -> None:
    (dist / "index.html").unlink()
    with TestClient(make_app(tmp_path, dist)) as client:
        assert client.get("/config").status_code == 404
        assert client.get("/assets/app-abc123.js").status_code == 404


def test_a_build_made_after_startup_is_picked_up(tmp_path: Path) -> None:
    root = tmp_path / "later"
    with TestClient(make_app(tmp_path, root)) as client:
        assert client.get("/config").status_code == 404
        root.mkdir()
        (root / "index.html").write_text(INDEX)
        assert_index(client.get("/config"))


# --- path traversal ------------------------------------------------------------------------


@pytest.mark.parametrize(
    "path",
    [
        "/%2e%2e/secret",
        "/%2e%2e/secret.txt",
        "/assets/%2e%2e/%2e%2e/secret.txt",
        "/..%2fsecret.txt",
        "/%2e%2e%2fsecret",
    ],
)
def test_path_traversal_never_leaves_the_build_dir(client: TestClient, path: str) -> None:
    # The test client decodes these into scope paths such as "/../secret" or
    # "//etc/passwd", so they reach the handler as real traversal attempts.
    response = client.get(path)
    assert response.status_code == 404
    assert response.json() == NOT_FOUND


def test_absolute_paths_stay_relative_to_the_build_dir(client: TestClient) -> None:
    # "/%2Fetc%2Fpasswd" reaches the app as "//etc/passwd": it names "etc/passwd"
    # inside the build dir (a client-side route), never the system file.
    assert_index(client.get("/%2Fetc%2Fpasswd"))
    assert client.get("/%2Fetc%2Fpasswd.txt").status_code == 404


@pytest.mark.parametrize(
    "url_path",
    ["/../secret", "/../secret.txt", "/assets/../../secret.txt", "../secret", "/etc/passwd",
     "//etc/passwd", "/a\x00b", "/assets/", "/", ""],
)  # fmt: skip
def test_resolve_file_rejects_anything_outside_the_root_or_not_a_file(
    dist: Path, url_path: str
) -> None:
    assert resolve_file(dist, url_path) is None


def test_resolve_file_finds_real_files(dist: Path) -> None:
    assert resolve_file(dist, "/assets/app-abc123.js") == (dist / "assets/app-abc123.js").resolve()
    assert resolve_file(dist, "/assets/../index.html") == (dist / "index.html").resolve()


def test_resolve_file_rejects_symlinks_pointing_out_of_the_root(dist: Path) -> None:
    os.symlink(dist.parent / "secret.txt", dist / "link.txt")
    assert resolve_file(dist, "/link.txt") is None
