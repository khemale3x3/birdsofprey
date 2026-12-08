"""Local documentation link checks."""

from __future__ import annotations

import re
import os
from dataclasses import dataclass
from pathlib import Path
from urllib.parse import unquote


_INLINE_LINK = re.compile(r"!?\[[^\]]*\]\(([^)]+)\)")
_IGNORED_SCHEMES = ("http://", "https://", "mailto:", "tel:")
_EXCLUDED_DIRS = {".git", ".venv", "node_modules", "build", "dist"}


@dataclass(frozen=True)
class DocsCheckResult:
    markdown_files: int
    local_links: int
    failures: tuple[str, ...]

    @property
    def ok(self) -> bool:
        return not self.failures


def _link_target(raw: str) -> str:
    raw = raw.strip()
    if raw.startswith("<") and ">" in raw:
        raw = raw[1 : raw.index(">")]
    else:
        # Keep a target without an optional Markdown title.
        match = re.match(r"^(\S+)(?:\s+[\"'].+[\"'])?$", raw)
        if match:
            raw = match.group(1)
    return unquote(raw)


def check_docs(root: Path | str) -> DocsCheckResult:
    root = Path(root).resolve()
    markdown_files = []
    for current, dirs, filenames in os.walk(root):
        dirs[:] = sorted(directory for directory in dirs if directory not in _EXCLUDED_DIRS)
        markdown_files.extend(
            Path(current) / filename for filename in filenames if filename.endswith(".md")
        )
    markdown_files.sort()

    local_links = 0
    failures: list[str] = []
    for source in markdown_files:
        try:
            text = source.read_text(encoding="utf-8")
        except (OSError, UnicodeDecodeError) as exc:
            failures.append(f"{source.relative_to(root)}: cannot read Markdown ({exc})")
            continue

        for raw in _INLINE_LINK.findall(text):
            target = _link_target(raw)
            if not target or target.startswith("#"):
                continue
            if target.lower().startswith(_IGNORED_SCHEMES):
                continue

            local_links += 1
            file_part = target.split("#", 1)[0].split("?", 1)[0]
            if not file_part:
                continue
            resolved = (source.parent / file_part).resolve()
            if not resolved.exists():
                try:
                    display_source = source.relative_to(root)
                except ValueError:
                    display_source = source
                failures.append(f"{display_source}: missing link target '{target}'")

    return DocsCheckResult(len(markdown_files), local_links, tuple(failures))
