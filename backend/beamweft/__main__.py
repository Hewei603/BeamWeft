"""Allow both ``python -m beamweft`` and isolated ``python -I .../beamweft/__main__.py`` invocation."""
from pathlib import Path
import sys

if __package__ in (None, ""):
    _backend = str(Path(__file__).resolve().parents[1])
    if _backend not in sys.path:
        sys.path.insert(0, _backend)
    from beamweft.cli import main
else:
    from .cli import main

if __name__ == "__main__":
    raise SystemExit(main())
