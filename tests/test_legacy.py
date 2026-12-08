"""Compatibility and safe migration from Sellbird and Harvey to Ale."""

import os
import subprocess
import sys
import tomllib
from pathlib import Path

import pytest

import ale
import ale.legacy as legacy
import harvey
import harvey.cli
import sellbird
import sellbird.state
from tests.test_dashboard_live_status import client, env  # noqa: F401

ROOT = Path(__file__).resolve().parent.parent


def _old_install(root: Path, prefix: str = "sellbird"):
    (root / "data").mkdir()
    (root / "data" / f"{prefix}.db").write_bytes(b"old db")
    (root / "data" / f"{prefix}.log").write_text("log\n")
    (root / f"{prefix}.local.yaml").write_text("product: old\n")


def test_moves_sellbird_files_and_sqlite_sidecars_to_ale(tmp_path):
    _old_install(tmp_path)
    (tmp_path / "data" / "sellbird.db-wal").write_bytes(b"recent writes")
    (tmp_path / "data" / "dashboard-token").write_text("dashboard-secret\n")
    (tmp_path / "data" / "dashboard-token").chmod(0o600)
    (tmp_path / "data" / "agent-token").write_text("agent-secret\n")

    notes = legacy.migrate_files(tmp_path)

    assert (tmp_path / "ale.local.yaml").read_text() == "product: old\n"
    assert (tmp_path / "data" / "ale.db").read_bytes() == b"old db"
    assert (tmp_path / "data" / "ale.db-wal").read_bytes() == b"recent writes"
    assert (tmp_path / "data" / "ale.log").read_text() == "log\n"
    assert (tmp_path / "data" / "ale-dashboard-token").read_text() == "dashboard-secret\n"
    assert (tmp_path / "data" / "ale-agent-token").read_text() == "agent-secret\n"
    assert (tmp_path / "data" / "ale-dashboard-token").stat().st_mode & 0o777 == 0o600
    assert not (tmp_path / "data" / "sellbird.db").exists()
    assert "Moved data/sellbird.db to data/ale.db." in notes


@pytest.mark.parametrize("prefix", ["sellbird", "harvey"])
def test_moves_old_config_and_database_names(tmp_path, prefix):
    _old_install(tmp_path, prefix)

    notes = legacy.migrate_files(tmp_path)

    assert (tmp_path / "ale.local.yaml").read_text() == "product: old\n"
    assert (tmp_path / "data" / "ale.db").read_bytes() == b"old db"
    assert (tmp_path / "data" / "ale.log").exists()
    assert not (tmp_path / f"{prefix}.local.yaml").exists()
    assert any("Moved " in note for note in notes)


def test_supports_the_tracked_sellbird_config_name(tmp_path):
    (tmp_path / "sellbird.yaml").write_text("product: legacy\n")

    notes = legacy.migrate_files(tmp_path)

    assert (tmp_path / "ale.yaml").read_text() == "product: legacy\n"
    assert notes == ["Moved sellbird.yaml to ale.yaml."]


def test_nothing_to_do_says_nothing(tmp_path):
    assert legacy.migrate_files(tmp_path) == []


def test_never_overwrites_a_file_under_the_new_name(tmp_path):
    _old_install(tmp_path)
    (tmp_path / "ale.local.yaml").write_text("product: new\n")

    notes = legacy.migrate_files(tmp_path)

    assert (tmp_path / "ale.local.yaml").read_text() == "product: new\n"
    assert (tmp_path / "sellbird.local.yaml").read_text() == "product: old\n"
    assert any("Left sellbird.local.yaml alone" in note for note in notes)
    assert (tmp_path / "data" / "ale.db").exists()


def test_waits_while_a_legacy_process_is_still_running(tmp_path, monkeypatch):
    _old_install(tmp_path)
    (tmp_path / "data" / "sellbird.pid").write_text("4242")
    monkeypatch.setattr("ale.pidfile.pid_alive", lambda pid: pid == 4242)

    notes = legacy.migrate_files(tmp_path)

    assert notes == [
        "An older Ale/Sellbird process is still running here (process 4242). "
        "Stop it, then run Ale again to move its files over."
    ]
    assert (tmp_path / "data" / "sellbird.db").exists()
    assert not (tmp_path / "data" / "ale.db").exists()


def test_waits_for_a_dashboard_recorded_as_running(tmp_path, monkeypatch):
    _old_install(tmp_path)
    (tmp_path / "data" / "dashboard.json").write_text(
        '{"host":"127.0.0.1","port":5555,"instance":"test","pid":4242}'
    )
    monkeypatch.setattr("ale.pidfile.pid_alive", lambda pid: pid == 4242)

    assert "4242" in legacy.migrate_files(tmp_path)[0]
    assert (tmp_path / "data" / "sellbird.db").exists()


def test_removes_a_dead_legacy_pidfile_after_migration(tmp_path, monkeypatch):
    _old_install(tmp_path)
    (tmp_path / "data" / "sellbird.pid").write_text("4242")
    monkeypatch.setattr("ale.pidfile.pid_alive", lambda pid: False)

    legacy.migrate_files(tmp_path)

    assert not (tmp_path / "data" / "sellbird.pid").exists()
    assert (tmp_path / "data" / "ale.db").exists()


def test_ale_settings_win_over_sellbird_and_harvey_settings():
    env = {
        "HARVEY_HUMANIZER_SKILL": "/older/skill.md",
        "SELLBIRD_HUMANIZER_SKILL": "/old/skill.md",
        "SELLBIRD_UID": "501",
        "ALE_UID": "1000",
        "PATH": "/bin",
    }

    adopted = legacy.adopt_legacy_env(env)

    assert adopted == ["ALE_HUMANIZER_SKILL"]
    assert env["ALE_HUMANIZER_SKILL"] == "/old/skill.md"
    assert env["ALE_UID"] == "1000"


def test_legacy_home_environment_variables_are_fallbacks(tmp_path):
    assert ale.paths.resolve_home(
        env={"SELLBIRD_HOME": str(tmp_path / "sellbird")},
        package_root=tmp_path / "not-checkout",
    ) == (tmp_path / "sellbird").resolve()
    assert ale.paths.resolve_home(
        env={"HARVEY_HOME": str(tmp_path / "harvey")},
        package_root=tmp_path / "not-checkout",
    ) == (tmp_path / "harvey").resolve()


def test_sellbird_module_imports_are_aliased_to_ale_modules():
    import ale.state

    assert sellbird.state is ale.state


def test_legacy_setting_reaches_a_module_that_reads_it_at_import():
    code = "import ale.humanize as h; print(h.SKILL_PATH)"
    env = {k: v for k, v in os.environ.items()
           if not k.startswith(("HARVEY_", "SELLBIRD_", "ALE_"))}
    env["SELLBIRD_HUMANIZER_SKILL"] = "/old/skill.md"
    out = subprocess.run([sys.executable, "-c", code], env=env, cwd=ROOT,
                         capture_output=True, text=True, check=True).stdout
    assert Path(out.strip()) == Path("/old/skill.md")


def test_old_harvey_command_runs_ale(monkeypatch, capsys):
    ran = []
    monkeypatch.setattr("ale.cli.main", lambda: ran.append(sys.argv[0]))
    monkeypatch.setattr(sys, "argv", ["harvey", "status"])

    harvey.cli.main()

    assert ran == ["ale"]
    assert "Harvey is now Ale" in capsys.readouterr().err


@pytest.mark.parametrize("module", ["ale", "sellbird", "harvey"])
def test_package_names_run_as_modules(module):
    result = subprocess.run([sys.executable, "-m", module, "--help"], cwd=ROOT,
                            capture_output=True, text=True)
    assert result.returncode == 0, result.stderr
    assert "ale" in result.stdout.lower()
    assert ("Harvey is now Ale" in result.stderr) == (module == "harvey")


def test_package_declares_new_and_compatibility_commands():
    project = tomllib.loads((ROOT / "pyproject.toml").read_text())
    assert project["project"]["name"] == "ale"
    assert project["project"]["scripts"] == {
        "ale": "ale.cli:main",
        "sellbird": "sellbird.cli:main",
        "harvey": "harvey.cli:main",
    }
    assert {"ale*", "sellbird*", "harvey*"} <= set(
        project["tool"]["setuptools"]["packages"]["find"]["include"]
    )


def test_old_files_stay_out_of_git():
    ignored = (ROOT / ".gitignore").read_text().splitlines()
    assert {"harvey.local.yaml", "harvey.local.yaml.*", "ale.local.yaml",
            "data/", "*.db"} <= set(ignored)


def test_moving_files_leaves_the_dashboard_notice(tmp_path):
    _old_install(tmp_path)
    legacy.migrate_files(tmp_path)
    assert legacy.welcome_pending(tmp_path)
    legacy.dismiss_welcome(tmp_path)
    assert not legacy.welcome_pending(tmp_path)
    legacy.dismiss_welcome(tmp_path)


def test_no_notice_when_nothing_moved(tmp_path):
    assert legacy.migrate_files(tmp_path) == []
    assert not legacy.welcome_pending(tmp_path)


def test_no_notice_when_every_file_was_left_alone(tmp_path):
    (tmp_path / "sellbird.local.yaml").write_text("product: old\n")
    (tmp_path / "ale.local.yaml").write_text("product: new\n")
    legacy.migrate_files(tmp_path)
    assert not legacy.welcome_pending(tmp_path)


def test_dashboard_shows_migration_notice_until_dismissed(client, tmp_path, monkeypatch):
    root = tmp_path / "install"
    root.mkdir()
    _old_install(root)
    legacy.migrate_files(root)
    monkeypatch.setattr(legacy, "PROJECT_ROOT", root)
    assert client.get("/api/rename-notice").json() == {"show": True}
    assert client.post("/api/rename-notice/dismiss").json()["success"]
    assert client.get("/api/rename-notice").json() == {"show": False}
