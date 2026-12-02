"""Allow the bundled OpenUSD wheel to load from deep Windows install paths."""

import os
import sys
from pathlib import Path


if sys.platform == "win32":
    # OpenUSD's plugin search normalizes slashes. Supply the normal absolute
    # path because normalizing the Win32 extended path prefix breaks discovery.
    plugins = Path(__file__).resolve().parent / "Lib" / "site-packages" / "pxr" / "pluginfo"
    os.environ["PXR_PLUGINPATH_NAME"] = str(plugins / "plugInfo.json")

    def extended_path(entry):
        absolute = str(Path(entry).resolve())
        if absolute.startswith("\\\\?\\"):
            return absolute
        if absolute.startswith("\\\\"):
            return "\\\\?\\UNC\\" + absolute[2:]
        return "\\\\?\\" + absolute

    sys.path = [extended_path(entry) for entry in sys.path]
