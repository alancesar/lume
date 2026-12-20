import errno
import os
import threading
from pathlib import Path
from typing import Any

import pytest

from smarthouse.config.store import ConfigDecodeError, ConfigStore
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
V3 = V1.replace("Teto", "Teto novo")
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


def fail_nth(monkeypatch: pytest.MonkeyPatch, name: str, nth: int) -> None:
    """Make the nth call (1-based) of os.<name> raise; others delegate to the real one."""
    real = getattr(os, name)
    count = 0

    def wrapper(*args: Any, **kwargs: Any) -> Any:
        nonlocal count
        count += 1
        if count == nth:
            raise OSError("disk on fire")
        return real(*args, **kwargs)

    monkeypatch.setattr(os, name, wrapper)


# With a backup present a write does: [fsync file, replace, fsync dir] for the
# backup, then the same three for config.yaml. os.replace #1/#2 and os.fsync
# #1/#3 are the backup/config steps. A failure in the config step may already
# have rotated the backup (losing only the older generation).
@pytest.mark.parametrize(
    ("name", "nth", "backup_rotated"),
    [
        ("replace", 1, False),
        ("replace", 2, True),
        ("fsync", 1, False),
        ("fsync", 3, True),
    ],
    ids=["backup-replace", "config-replace", "backup-fsync", "config-fsync"],
)
def test_failure_mid_write_leaves_config_intact_and_no_temp_files(
    store: ConfigStore,
    monkeypatch: pytest.MonkeyPatch,
    name: str,
    nth: int,
    backup_rotated: bool,
) -> None:
    store.write(V1, KNOWN)
    store.write(V2, KNOWN)  # config=V2, bak=V1
    fail_nth(monkeypatch, name, nth)
    with pytest.raises(OSError, match="disk on fire"):
        store.write(V3, KNOWN)
    monkeypatch.undo()

    assert store.path.read_text() == V2
    assert store.backup_path.read_text() == (V2 if backup_rotated else V1)
    assert leftovers(store.path.parent) == []


@pytest.mark.parametrize("nth", [2, 4])
def test_directory_fsync_failure_is_tolerated(
    store: ConfigStore, monkeypatch: pytest.MonkeyPatch, nth: int
) -> None:
    store.write(V1, KNOWN)
    store.write(V2, KNOWN)
    fail_nth(monkeypatch, "fsync", nth)
    store.write(V3, KNOWN)
    monkeypatch.undo()
    assert store.path.read_text() == V3
    assert store.backup_path.read_text() == V2


def test_failure_on_first_write_leaves_no_config_file(
    store: ConfigStore, monkeypatch: pytest.MonkeyPatch
) -> None:
    fail_nth(monkeypatch, "replace", 1)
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


def test_existing_file_mode_is_preserved_and_copied_to_backup(store: ConfigStore) -> None:
    store.write(V1, KNOWN)
    store.path.chmod(0o640)
    store.write(V2, KNOWN)
    assert store.path.stat().st_mode & 0o777 == 0o640
    assert store.backup_path.stat().st_mode & 0o777 == 0o640


def test_new_file_honors_umask(tmp_path: Path) -> None:
    old = os.umask(0o027)
    try:
        store = ConfigStore(tmp_path / "config.yaml")
        store.write(V1, KNOWN)
    finally:
        os.umask(old)
    assert store.path.stat().st_mode & 0o777 == 0o640


def test_symlinked_config_keeps_link_and_updates_target(tmp_path: Path) -> None:
    real = tmp_path / "real" / "target.yaml"
    real.parent.mkdir()
    real.write_text(V1)
    link = tmp_path / "config.yaml"
    link.symlink_to(real)
    store = ConfigStore(link)
    store.write(V2, KNOWN)
    assert link.is_symlink()
    assert real.read_text() == V2
    assert (real.parent / "target.yaml.bak").read_text() == V1
    assert store.read_text() == V2


def test_backup_is_not_overwritten_by_hand_broken_current_file(store: ConfigStore) -> None:
    store.write(V1, KNOWN)
    store.write(V2, KNOWN)  # bak=V1
    store.path.write_text("rooms: [broken")
    assert store.write(V3, KNOWN).issues == []
    assert store.path.read_text() == V3
    assert store.backup_path.read_text() == V1


def test_backup_rotates_when_current_is_schema_valid_but_device_unknown(store: ConfigStore) -> None:
    store.write(V1, KNOWN)
    assert store.write(V2, KNOWN).issues == []
    # d1 is no longer known: V2 is still syntax+schema valid, so it is backed up.
    assert store.write(V3.replace("d1", "d2"), ["d2"]).issues == []
    assert store.backup_path.read_text() == V2


def test_read_text_raises_decode_error_on_non_utf8(store: ConfigStore) -> None:
    store.path.write_bytes(b"rooms: \xff\xfe\n")
    with pytest.raises(ConfigDecodeError):
        store.read_text()


def test_load_reports_non_utf8_as_issue_with_position(store: ConfigStore) -> None:
    store.path.write_bytes(b"rooms:\n  - id: \xff\n")
    result = store.load(KNOWN)
    assert result is not None
    assert result.config is None
    assert len(result.issues) == 1
    issue = result.issues[0]
    assert issue.path == ()
    assert "UTF-8" in issue.message
    assert (issue.line, issue.column) == (2, 9)


def test_write_works_over_non_utf8_file_and_keeps_backup(store: ConfigStore) -> None:
    store.write(V1, KNOWN)
    store.write(V2, KNOWN)  # bak=V1
    store.path.write_bytes(b"\xff\xfe garbage")
    assert store.write(V3, KNOWN).issues == []
    assert store.path.read_text() == V3
    assert store.backup_path.read_text() == V1


def test_concurrent_writes_do_not_lose_a_generation(
    store: ConfigStore, monkeypatch: pytest.MonkeyPatch
) -> None:
    store.write(V1, KNOWN)
    b_read = threading.Event()
    a_done = threading.Event()
    real = ConfigStore._read_current

    def hooked(self: ConfigStore) -> Any:
        snapshot = real(self)
        if threading.current_thread().name == "B":
            b_read.set()
            a_done.wait(0.5)  # times out when the lock serializes A behind B
        return snapshot

    monkeypatch.setattr(ConfigStore, "_read_current", hooked)

    def run_a() -> None:
        b_read.wait(2)
        store.write(V2, KNOWN)
        a_done.set()

    a = threading.Thread(target=run_a, name="A")
    b = threading.Thread(target=lambda: store.write(V3, KNOWN), name="B")
    b.start()
    a.start()
    b.join(5)
    a.join(5)
    monkeypatch.undo()

    final = store.path.read_text()
    assert final in {V2, V3}
    assert store.backup_path.read_text() == (V3 if final == V2 else V2)


def test_from_settings_uses_data_dir(tmp_path: Path) -> None:
    store = ConfigStore.from_settings(Settings(data_dir=tmp_path))
    assert store.path == tmp_path / "config.yaml"
    assert store.backup_path == tmp_path / "config.yaml.bak"


# --- create: initial config, never overwrites (issue #35) -------------------


def test_create_writes_a_missing_file_without_backup(tmp_path: Path) -> None:
    store = ConfigStore(tmp_path / "sub" / "config.yaml")
    assert store.create(V1, KNOWN) is True
    assert store.path.read_text() == V1
    assert not store.backup_path.exists()
    assert leftovers(store.path.parent) == []


@pytest.mark.parametrize("current", [V2, "not: [valid", b"\xff\xfe"])
def test_create_never_touches_an_existing_file_or_backup(
    store: ConfigStore, current: str | bytes
) -> None:
    raw = current if isinstance(current, bytes) else current.encode()
    store.path.write_bytes(raw)
    store.backup_path.write_bytes(b"old backup")
    os.chmod(store.path, 0o640)
    before = os.stat(store.path)
    assert store.create(V1, KNOWN) is False
    after = os.stat(store.path)
    assert store.path.read_bytes() == raw
    assert store.backup_path.read_bytes() == b"old backup"
    assert (after.st_ino, after.st_mtime_ns, after.st_mode) == (
        before.st_ino,
        before.st_mtime_ns,
        before.st_mode,
    )
    assert leftovers(store.path.parent) == []


def test_create_with_invalid_text_raises_and_writes_nothing(store: ConfigStore) -> None:
    with pytest.raises(ValueError):
        store.create(V1, ["other"])
    assert not store.path.exists()
    assert leftovers(store.path.parent) == []


def test_create_does_not_clobber_a_file_that_appears_after_the_check(
    store: ConfigStore, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A hand-made file landing between the existence check and the write survives."""

    def racing(self: ConfigStore) -> None:
        store.path.write_text(V2)
        return None

    monkeypatch.setattr(ConfigStore, "_read_current", racing)
    assert store.create(V1, KNOWN) is False
    monkeypatch.undo()
    assert store.path.read_text() == V2
    assert not store.backup_path.exists()
    assert leftovers(store.path.parent) == []


def test_create_does_not_follow_a_dangling_symlink_over_its_target(tmp_path: Path) -> None:
    link = tmp_path / "config.yaml"
    link.symlink_to(tmp_path / "elsewhere.yaml")
    store = ConfigStore(link)
    assert store.create(V1, KNOWN) is True
    assert link.is_symlink()
    assert (tmp_path / "elsewhere.yaml").read_text() == V1


def test_concurrent_put_and_create_never_lose_the_put(
    store: ConfigStore, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The in-process lock serializes create against write: create sees the PUT."""
    entered = threading.Event()
    release = threading.Event()
    original = ConfigStore._read_current

    def hooked(self: ConfigStore) -> Any:
        if threading.current_thread().name == "put":
            entered.set()
            release.wait(2)
        return original(self)

    monkeypatch.setattr(ConfigStore, "_read_current", hooked)
    put = threading.Thread(target=store.write, args=(V2, KNOWN), name="put")
    put.start()
    assert entered.wait(2)
    outcome: list[bool] = []
    creator = threading.Thread(target=lambda: outcome.append(store.create(V1, KNOWN)))
    creator.start()
    release.set()
    put.join(2)
    creator.join(2)
    monkeypatch.undo()
    assert outcome == [False]
    assert store.path.read_text() == V2


@pytest.mark.parametrize("err", [errno.EPERM, errno.ENOTSUP, errno.EXDEV, errno.EOPNOTSUPP])
def test_create_falls_back_to_exclusive_open_when_links_are_unsupported(
    store: ConfigStore, monkeypatch: pytest.MonkeyPatch, err: int
) -> None:
    def no_link(src: Any, dst: Any) -> None:
        raise OSError(err, os.strerror(err))

    monkeypatch.setattr(os, "link", no_link)
    assert store.create(V1, KNOWN) is True
    assert store.path.read_text() == V1
    assert leftovers(store.path.parent) == []


def test_exclusive_fallback_does_not_clobber_either(
    store: ConfigStore, monkeypatch: pytest.MonkeyPatch
) -> None:
    def no_link(src: Any, dst: Any) -> None:
        store.path.write_text(V2)  # appears just before the fallback open
        raise OSError(errno.EPERM, "nope")

    monkeypatch.setattr(os, "link", no_link)
    assert store.create(V1, KNOWN) is False
    monkeypatch.undo()
    assert store.path.read_text() == V2
    assert leftovers(store.path.parent) == []


def test_create_propagates_other_link_errors_and_leaves_nothing(
    store: ConfigStore, monkeypatch: pytest.MonkeyPatch
) -> None:
    def no_link(src: Any, dst: Any) -> None:
        raise OSError(errno.EIO, "disk")

    monkeypatch.setattr(os, "link", no_link)
    with pytest.raises(OSError):
        store.create(V1, KNOWN)
    monkeypatch.undo()
    assert not store.path.exists()
    assert leftovers(store.path.parent) == []


def test_create_failure_writing_temp_leaves_nothing(
    store: ConfigStore, monkeypatch: pytest.MonkeyPatch
) -> None:
    fail_nth(monkeypatch, "fsync", 1)
    with pytest.raises(OSError):
        store.create(V1, KNOWN)
    monkeypatch.undo()
    assert not store.path.exists()
    assert leftovers(store.path.parent) == []


def test_exclusive_fallback_failure_removes_the_partial_file(
    store: ConfigStore, monkeypatch: pytest.MonkeyPatch
) -> None:
    def no_link(src: Any, dst: Any) -> None:
        raise OSError(errno.EPERM, "nope")

    monkeypatch.setattr(os, "link", no_link)
    fail_nth(monkeypatch, "fsync", 2)  # 1st: temp file; 2nd: the in-place file
    with pytest.raises(OSError):
        store.create(V1, KNOWN)
    monkeypatch.undo()
    assert not store.path.exists()
    assert leftovers(store.path.parent) == []


@pytest.mark.parametrize("fallback", [False, True])
def test_created_file_honors_umask(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, fallback: bool
) -> None:
    if fallback:

        def no_link(src: Any, dst: Any) -> None:
            raise OSError(errno.EPERM, "nope")

        monkeypatch.setattr(os, "link", no_link)
    store = ConfigStore(tmp_path / "config.yaml")
    old = os.umask(0o027)
    try:
        assert store.create(V1, KNOWN) is True
    finally:
        os.umask(old)
    assert os.stat(store.path).st_mode & 0o777 == 0o640
