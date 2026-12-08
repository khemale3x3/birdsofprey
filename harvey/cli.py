"""Compatibility for the old ``harvey`` command."""

import sys
from pathlib import Path

from harvey import NOTICE


def _find_ale():
    """An older editable install may not yet map the ``ale`` package, so
    after updating the checkout Python may not see ``ale``
    until ``pip install -e .`` runs again. It sits next to this package in
    the same checkout, so point Python at the checkout."""
    try:
        import ale  # noqa: F401
    except ModuleNotFoundError:
        checkout = Path(__file__).resolve().parent.parent
        if (checkout / "ale" / "__init__.py").is_file():
            sys.path.insert(0, str(checkout))


def main():
    print(NOTICE, file=sys.stderr)
    _find_ale()
    from ale.cli import main as ale_main
    sys.argv[0] = "ale"
    return ale_main()
