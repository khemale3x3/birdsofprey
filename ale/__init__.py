"""Ale — an open-source outreach platform with configurable AI providers."""

import sys

# Fail with a sentence someone can act on, not a SyntaxError from deep inside
# a module. `python3 -m venv` on macOS builds from the system 3.9, so this is
# the single most likely first-run problem.
if sys.version_info < (3, 11):  # pragma: no cover - version guard
    raise RuntimeError(
        f"Ale needs Python 3.11+, but this is "
        f"{sys.version_info.major}.{sys.version_info.minor} "
        f"({sys.executable}). On macOS `python3` is the system 3.9 — rebuild "
        f"the venv from a newer Python:\n"
        f"    brew install python@3.13\n"
        f"    rm -rf .venv && $(brew --prefix)/bin/python3.13 -m venv .venv\n"
        f"    source .venv/bin/activate && pip install -e ."
    )

# Resolve environment aliases before importing paths.py, which snapshots the
# selected home folder at import time. Ale's names always take precedence.
import os

for _prefix in ("SELLBIRD_", "HARVEY_"):
    for _name, _value in tuple(os.environ.items()):
        if _name.startswith(_prefix):
            os.environ.setdefault("ALE_" + _name[len(_prefix):], _value)

# The previous names remain accepted for existing installations.
from ale.legacy import adopt_legacy_env  # noqa: E402

LEGACY_ENV = adopt_legacy_env()
