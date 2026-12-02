"""Give the Windows extension loader absolute paths to the bundled USD files."""

import sys
from pathlib import Path


if sys.platform == "win32":
    def extended_path(entry):
        absolute = str(Path(entry).resolve())
        if absolute.startswith("\\\\?\\"):
            return absolute
        if absolute.startswith("\\\\"):
            return "\\\\?\\UNC\\" + absolute[2:]
        return "\\\\?\\" + absolute

    sys.path = [extended_path(entry) for entry in sys.path]
