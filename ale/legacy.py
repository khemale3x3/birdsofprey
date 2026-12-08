"""Migrate Harvey- and Sellbird-era installs to Ale's names."""

from __future__ import annotations

import os
from pathlib import Path

from ale.paths import PROJECT_ROOT

# SQLite's WAL and SHM files must move with their database to retain writes.
FILES = [
    ("sellbird.yaml", "ale.yaml"),
    ("sellbird.local.yaml", "ale.local.yaml"),
    ("harvey.yaml", "ale.yaml"),
    ("harvey.local.yaml", "ale.local.yaml"),
    ("data/sellbird.db", "data/ale.db"),
    ("data/sellbird.db-wal", "data/ale.db-wal"),
    ("data/sellbird.db-shm", "data/ale.db-shm"),
    ("data/sellbird.log", "data/ale.log"),
    ("data/harvey.db", "data/ale.db"),
    ("data/harvey.db-wal", "data/ale.db-wal"),
    ("data/harvey.db-shm", "data/ale.db-shm"),
    ("data/harvey.log", "data/ale.log"),
    ("data/dashboard-token", "data/ale-dashboard-token"),
    ("data/agent-token", "data/ale-agent-token"),
]
OLD_PID_FILES = ("data/harvey.pid", "data/sellbird.pid")
WELCOME = "data/renamed-to-ale"
OLD_ENV_PREFIXES = ("SELLBIRD_", "HARVEY_")
NEW_ENV_PREFIX = "ALE_"


def adopt_legacy_env(environ=os.environ) -> list[str]:
    """Copy old settings to Ale names, with the newest name taking priority."""
    adopted = []
    for prefix in OLD_ENV_PREFIXES:
        for name, value in tuple(environ.items()):
            if not name.startswith(prefix):
                continue
            new_name = NEW_ENV_PREFIX + name[len(prefix):]
            if new_name not in environ:
                environ[new_name] = value
                adopted.append(new_name)
    return sorted(adopted)


def _old_process_running(root: Path) -> int | None:
    from ale.pidfile import pid_alive, read_pid

    for relative in OLD_PID_FILES:
        pid = read_pid(root / relative)
        if pid and pid_alive(pid):
            return pid

    from ale.dashboard_instance import read as read_dashboard

    dashboard = read_dashboard(root / "data")
    if dashboard and dashboard.pid != os.getpid() and pid_alive(dashboard.pid):
        return dashboard.pid
    return None


def migrate_files(root: Path = PROJECT_ROOT) -> list[str]:
    """Move legacy files when their Ale destination is free."""
    pending = [(root / old, root / new) for old, new in FILES if (root / old).exists()]
    if not pending:
        return []

    pid = _old_process_running(root)
    if pid:
        return [
            f"An older Ale/Sellbird process is still running here (process {pid}). "
            "Stop it, then run Ale again to move its files over."
        ]

    notes = []
    for old, new in pending:
        old_name = old.relative_to(root).as_posix()
        new_name = new.relative_to(root).as_posix()
        if new.exists():
            notes.append(
                f"Left {old_name} alone: {new_name} already exists. "
                "Compare them and keep the one you want."
            )
            continue
        try:
            new.parent.mkdir(parents=True, exist_ok=True)
            old.rename(new)
        except OSError as exc:
            notes.append(f"Couldn't move {old_name} to {new_name}: {exc.strerror or exc}")
            continue
        notes.append(f"Moved {old_name} to {new_name}.")

    for relative in OLD_PID_FILES:
        stale = root / relative
        if stale.exists():
            try:
                stale.unlink()
            except OSError as exc:
                notes.append(f"Couldn't remove stale {relative}: {exc.strerror or exc}")

    if any(note.startswith("Moved ") for note in notes):
        _leave_welcome(root)
    return notes


def _leave_welcome(root: Path) -> None:
    try:
        path = root / WELCOME
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text("Legacy files moved to Ale's names. "
                        "The dashboard says so once, then deletes this.\n",
                        encoding="utf-8")
    except OSError:
        pass


def welcome_pending(root: Path | None = None) -> bool:
    return ((root or PROJECT_ROOT) / WELCOME).exists()


def dismiss_welcome(root: Path | None = None) -> None:
    try:
        ((root or PROJECT_ROOT) / WELCOME).unlink(missing_ok=True)
    except OSError:
        pass
