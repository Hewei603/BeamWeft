"""BeamWeft 2.1 unified CLI entry point (placeholder expanded in Milestone 2)."""
from __future__ import annotations

import argparse
import json
import sys

from . import __version__


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="beamweft", description="BeamWeft 2.1 laser optics simulation CLI")
    parser.add_argument("--version", action="version", version=f"beamweft {__version__}")
    sub = parser.add_subparsers(dest="command")
    sub.add_parser("info", help="Print BeamWeft core environment info")
    args = parser.parse_args(argv)
    if args.command == "info":
        import beamweft.core as core  # noqa: F401
        print(json.dumps({"version": __version__, "core": "ready", "python": sys.version.split()[0]}, indent=2))
        return 0
    parser.print_help()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
