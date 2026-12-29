"""Allow running `python -m fulcrum_deobf`."""

from .cli import main

if __name__ == "__main__":
    raise SystemExit(main())
