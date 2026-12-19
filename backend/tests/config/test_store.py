import os
from pathlib import Path

import pytest

from smarthouse.config.store import ConfigStore
from smarthouse.settings import Settings

V1 = """\
# first version
rooms:
  - id: sala
    name: Sala
    lamps:
      - id: teto
        name: Teto
        device: d1
"""

V2 = V1.replace("Teto", "Teto principal")
KNOWN = ["d1", "d2"]


@pytest.fixture
def store(tmp_path: Path) -> ConfigStore:
    return ConfigStore(tmp_path / "config.yaml")


def leftovers(directory: Path) -> list[str]:
    return sorted(
        p.name for p in directory.iterdir() if p.name not in {"config.yaml", "config.yaml.bak"}
    )


def test_read_text_of_missing_file_is_none_and_creates_nothing(tmp_path: Path) -> None:
    store = ConfigStore(tmp_path / "sub" / "config.yaml")
    assert store.read_text() is None
    assert not (tmp_path / "sub").exists()


def test_load_of_missing_file_is_none(store: ConfigStore) -> None:
    assert store.load(KNOWN) is None


def test_load_validates_stored_text(store: ConfigStore) -> None:
    assert store.write(V1, KNOWN).issues == []
    result = store.load(KNOWN)
    assert result is not None
    assert result.config is not None
    assert result.unassigned == ["d2"]


def test_first_write_creates_file_verbatim_without_backup(store: ConfigStore) -> None:
    result = store.write(V1, KNOWN)
    assert result.issues == []
    assert store.path.read_text() == V1
    assert not store.backup_path.exists()
    assert leftovers(store.path.parent) == []


def test_write_creates_missing_parent_directory(tmp_path: Path) -> None:
    store = ConfigStore(tmp_path / "a" / "b" / "config.yaml")
    assert store.write(V1, KNOWN).issues == []
    assert store.read_text() == V1


def test_second_write_keeps_previous_text_in_backup(store: ConfigStore) -> None:
    store.write(V1, KNOWN)
    store.write(V2, KNOWN)
    assert store.path.read_text() == V2
    assert store.backup_path.read_text() == V1


def test_identical_write_does_not_rotate_backup(store: ConfigStore) -> None:
    store.write(V1, KNOWN)
    store.write(V2, KNOWN)
    store.write(V2, KNOWN)
    assert store.path.read_text() == V2
    assert store.backup_path.read_text() == V1


def test_identical_first_write_creates_no_backup(store: ConfigStore) -> None:
    store.write(V1, KNOWN)
    store.write(V1, KNOWN)
    assert not store.backup_path.exists()


@pytest.mark.parametrize(
    "bad",
    [
        "rooms: [unclosed",
        "rooms: 3\n",
        V1.replace("d1", "ghost"),
        V1 + "      - id: abajur\n        name: Abajur\n        device: d1\n",
    ],
    ids=["syntax", "schema", "unknown-device", "duplicate-device"],
)
def test_invalid_content_writes_nothing(store: ConfigStore, bad: str) -> None:
    store.write(V1, KNOWN)
    store.write(V2, KNOWN)
    before = (store.path.read_bytes(), store.backup_path.read_bytes())
    result = store.write(bad, KNOWN)
    assert result.issues
    assert result.config is None
    assert (store.path.read_bytes(), store.backup_path.read_bytes()) == before
    assert leftovers(store.path.parent) == []


def test_invalid_content_on_empty_store_creates_nothing(tmp_path: Path) -> None:
    store = ConfigStore(tmp_path / "new" / "config.yaml")
    assert store.write("rooms: 3\n", KNOWN).issues
    assert not (tmp_path / "new").exists()


@pytest.mark.parametrize("target", ["replace", "fsync"])
def test_failure_mid_write_leaves_original_and_no_temp_files(
    store: ConfigStore, monkeypatch: pytest.MonkeyPatch, target: str
) -> None:
    store.write(V1, KNOWN)
    before = store.path.read_bytes()

    def boom(*args: object, **kwargs: object) -> None:
        raise OSError("disk on fire")

    monkeypatch.setattr(os, target, boom)
    with pytest.raises(OSError, match="disk on fire"):
        store.write(V2, KNOWN)
    monkeypatch.undo()

    assert store.path.read_bytes() == before
    assert leftovers(store.path.parent) == []


def test_failure_on_first_write_leaves_no_config_file(
    store: ConfigStore, monkeypatch: pytest.MonkeyPatch
) -> None:
    def boom(*args: object, **kwargs: object) -> None:
        raise OSError("nope")

    monkeypatch.setattr(os, "replace", boom)
    with pytest.raises(OSError):
        store.write(V1, KNOWN)
    monkeypatch.undo()
    assert not store.path.exists()
    assert leftovers(store.path.parent) == []


def test_temp_file_lives_in_same_directory_as_target(
    store: ConfigStore, monkeypatch: pytest.MonkeyPatch
) -> None:
    calls: list[tuple[str, str]] = []
    real = os.replace

    def spy(src: str | os.PathLike[str], dst: str | os.PathLike[str]) -> None:
        calls.append((str(src), str(dst)))
        real(src, dst)

    monkeypatch.setattr(os, "replace", spy)
    store.write(V1, KNOWN)
    store.write(V2, KNOWN)
    assert calls
    for src, _dst in calls:
        assert Path(src).parent == store.path.parent
    assert (str(store.path)) in {dst for _src, dst in calls}


def test_existing_file_mode_is_preserved(store: ConfigStore) -> None:
    store.write(V1, KNOWN)
    store.path.chmod(0o640)
    store.write(V2, KNOWN)
    assert store.path.stat().st_mode & 0o777 == 0o640


def test_from_settings_uses_data_dir(tmp_path: Path) -> None:
    store = ConfigStore.from_settings(Settings(data_dir=tmp_path))
    assert store.path == tmp_path / "config.yaml"
    assert store.backup_path == tmp_path / "config.yaml.bak"
