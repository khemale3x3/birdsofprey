"""Compatibility namespace for installations that imported ``sellbird``."""

from __future__ import annotations

import importlib
from importlib.abc import Loader, MetaPathFinder
from importlib.machinery import ModuleSpec
from pathlib import Path
import sys

import ale as _ale


class _AleAliasLoader(Loader):
    def __init__(self, target: str):
        self.target = target

    def create_module(self, spec):
        return importlib.import_module(self.target)

    def exec_module(self, module):
        pass


class _AleAliasFinder(MetaPathFinder):
    def find_spec(self, fullname, path=None, target=None):
        if not fullname.startswith("sellbird."):
            return None
        suffix = fullname.removeprefix("sellbird.")
        if suffix == "__main__":
            return None
        target_name = f"ale.{suffix}"
        package_root = Path(_ale.__file__).parent
        module_path = package_root.joinpath(*suffix.split("."))
        is_package = (module_path / "__init__.py").is_file()
        if not is_package and not module_path.with_suffix(".py").is_file():
            return None
        return ModuleSpec(fullname, _AleAliasLoader(target_name), is_package=is_package)


if not any(isinstance(finder, _AleAliasFinder) for finder in sys.meta_path):
    sys.meta_path.insert(0, _AleAliasFinder())

# Route legacy submodule imports through the compatibility finder above, while
# keeping the local __main__ wrapper available to ``python -m sellbird``.
__path__ = [str(Path(__file__).parent)]
__all__ = getattr(_ale, "__all__", ())
