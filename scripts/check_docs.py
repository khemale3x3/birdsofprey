#!/usr/bin/env python3
"""Check Markdown files for missing local link targets."""

from pathlib import Path
import sys


ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from ale.docs_check import check_docs


def main() -> int:
    result = check_docs(ROOT)
    if result.ok:
        print(
            f"Documentation check passed: {result.markdown_files} Markdown files, "
            f"{result.local_links} local links."
        )
        return 0

    print("Documentation check failed:", file=sys.stderr)
    for failure in result.failures:
        print(f"  - {failure}", file=sys.stderr)
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
