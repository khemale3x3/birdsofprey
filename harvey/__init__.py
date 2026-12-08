"""Harvey is an older name for Ale.

This package only keeps the old ``harvey`` command and ``python -m harvey``
working for a while after the rename, including for clones that ran
``git pull`` without reinstalling. Everything lives in ``ale``.
"""

NOTICE = ("Harvey is now Ale. Run `pip install -e .` once, then use `ale` "
          "instead of `harvey`.")
