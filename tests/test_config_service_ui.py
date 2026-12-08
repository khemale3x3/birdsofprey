import asyncio
import tempfile

import pytest

from ale.config_service import ConfigService
from ale.state import StateManager


@pytest.fixture
def service():
    directory = tempfile.TemporaryDirectory()
    state = StateManager(directory.name + "/ale.db")
    asyncio.run(state.init_db())
    yield ConfigService(state)
    directory.cleanup()


def test_config_save_history_and_rollback(service):
    asyncio.run(service.save("general", "timezone", {"timezone": "UTC"}))
    asyncio.run(service.save("general", "timezone", {"timezone": "America/New_York"}))

    history = asyncio.run(service.history("general", "timezone"))
    assert [row["version"] for row in history] == [2, 1]

    rolled = asyncio.run(service.rollback("general", "timezone", 1))
    assert rolled["version"] == 3
    assert rolled["value"] == {"timezone": "UTC"}


def test_config_rejects_non_object_and_missing_version(service):
    with pytest.raises(ValueError):
        asyncio.run(service.save("general", "timezone", "UTC"))
    with pytest.raises(ValueError):
        asyncio.run(service.rollback("general", "timezone", 999))
