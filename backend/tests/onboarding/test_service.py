"""import_devices against a repository that changes under it."""

from pathlib import Path

from smarthouse.devices import DeviceRepository
from smarthouse.onboarding import CloudDevice, SkippedDevice, import_devices


class RemovedMeanwhile(DeviceRepository):
    """The lamp is removed by someone else right before its key is updated."""

    def update_local_key(self, device_id: str, local_key: str) -> bool:
        self.remove(device_id)
        return super().update_local_key(device_id, local_key)


def lamp(device_id: str, key: str) -> CloudDevice:
    return CloudDevice(id=device_id, name=device_id, local_key=key, category="dj", sub=False)


def test_a_lamp_removed_during_the_import_does_not_stop_it(tmp_path: Path) -> None:
    repo = RemovedMeanwhile(tmp_path / "smarthouse.db", tmp_path / "master.key")
    repo.add("old", "Old", "k-old")
    result = import_devices(repo, [lamp("new-1", "k-1"), lamp("old", "k-2"), lamp("new-2", "k-3")])
    assert [d.id for d in result.imported] == ["new-1", "new-2"]
    assert result.updated == []
    assert result.skipped == [SkippedDevice("old", "old", "exists")]
    assert repo.known_devices() == ["new-1", "new-2"]
