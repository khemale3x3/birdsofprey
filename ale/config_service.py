"""Central configuration service for dashboard-managed Ale settings.

The existing YAML and .env sources remain compatible; the SQLite registry
adds versioned UI overrides, audit history, and safe rollback.
"""

from __future__ import annotations

import json
import uuid
from datetime import datetime, timezone

from ale.state import StateManager


def _utcnow() -> str:
    return datetime.now(timezone.utc).replace(tzinfo=None).isoformat()


class ConfigService:
    def __init__(self, state: StateManager):
        self.state = state

    async def init(self) -> None:
        await self.state.init_db()

    async def get(self, section: str, key: str = "") -> dict:
        value = await self.state.get_setting(
            f"ui_config:{section}:{key}" if key else f"ui_config:{section}"
        )
        if not value:
            return {}
        try:
            parsed = json.loads(value)
            return parsed if isinstance(parsed, dict) else {}
        except json.JSONDecodeError:
            return {}

    async def list_section(self, section: str) -> dict:
        async with self.state._connect() as db:
            db.row_factory = None
            async with db.execute(
                "SELECT key, value_json, version, updated_at "
                "FROM config_registry WHERE section = ? ORDER BY key",
                (section,),
            ) as cursor:
                rows = await cursor.fetchall()
        return {
            row[0]: {
                "value": json.loads(row[1]) if row[1] else {},
                "version": row[2],
                "updated_at": row[3],
            }
            for row in rows
        }

    async def save(self, section: str, key: str, value: dict,
                   source: str = "dashboard") -> dict:
        if not isinstance(value, dict):
            raise ValueError("Configuration value must be an object.")
        section = section.strip().lower()
        key = key.strip().lower()
        if not section or len(section) > 64:
            raise ValueError("Invalid configuration section.")

        await self.init()
        encoded = json.dumps(value, ensure_ascii=False, sort_keys=True)
        async with self.state._connect() as db:
            async with db.execute(
                "SELECT version FROM config_registry WHERE section = ? AND key = ?",
                (section, key),
            ) as cursor:
                row = await cursor.fetchone()
            version = (row[0] + 1) if row else 1
            await db.execute(
                """INSERT INTO config_registry
                   (section, key, value_json, version, updated_at)
                   VALUES (?, ?, ?, ?, ?)
                   ON CONFLICT(section, key) DO UPDATE SET
                   value_json=excluded.value_json,
                   version=excluded.version,
                   updated_at=excluded.updated_at""",
                (section, key, encoded, version, _utcnow()),
            )
            await db.execute(
                """INSERT INTO config_versions
                   (id, section, key, value_json, version, created_at, source)
                   VALUES (?, ?, ?, ?, ?, ?, ?)""",
                (uuid.uuid4().hex, section, key, encoded, version, _utcnow(), source),
            )
            await db.execute(
                """INSERT INTO config_audit
                   (id, section, key, action, detail, created_at)
                   VALUES (?, ?, ?, 'updated', ?, ?)""",
                (uuid.uuid4().hex, section, key,
                 f"Saved {section}/{key} at version {version}", _utcnow()),
            )
            await db.commit()

        await self.state.set_setting(
            f"ui_config:{section}:{key}" if key else f"ui_config:{section}",
            encoded,
        )
        return {"section": section, "key": key, "version": version, "value": value}

    async def history(self, section: str, key: str = "", limit: int = 20) -> list[dict]:
        limit = min(max(limit, 1), 100)
        sql = ("SELECT id, section, key, value_json, version, created_at, source "
               "FROM config_versions WHERE section = ?")
        params: list = [section]
        if key:
            sql += " AND key = ?"
            params.append(key)
        sql += " ORDER BY created_at DESC, version DESC LIMIT ?"
        params.append(limit)
        async with self.state._connect() as db:
            async with db.execute(sql, params) as cursor:
                rows = await cursor.fetchall()
        return [
            {"id": r[0], "section": r[1], "key": r[2],
             "value": json.loads(r[3]) if r[3] else {},
             "version": r[4], "created_at": r[5], "source": r[6]}
            for r in rows
        ]

    async def rollback(self, section: str, key: str, version: int) -> dict:
        async with self.state._connect() as db:
            async with db.execute(
                "SELECT value_json FROM config_versions "
                "WHERE section = ? AND key = ? AND version = ? "
                "ORDER BY created_at DESC LIMIT 1",
                (section, key, version),
            ) as cursor:
                row = await cursor.fetchone()
        if not row:
            raise ValueError("Configuration version was not found.")
        value = json.loads(row[0]) if row[0] else {}
        return await self.save(section, key, value, source=f"rollback:{version}")
