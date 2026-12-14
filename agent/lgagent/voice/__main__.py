"""python -m lgagent.voice --download   (setup.bat runs this)

Downloads the speech model named in customize/settings.jsonc
("voice" > "recognition") so the first L press doesn't have to.
"""
import sys
from pathlib import Path

from .. import jsonc
from . import download_models

SETTINGS = Path(__file__).resolve().parents[3] / "customize" / "settings.jsonc"


def recognition_settings() -> dict:
    try:
        data = jsonc.load(SETTINGS)
        rec = (data.get("voice") or {}).get("recognition") or {}
        return rec if isinstance(rec, dict) else {}
    except Exception:  # noqa: BLE001 - missing or broken settings: use defaults
        return {}


if __name__ == "__main__":
    if "--download" in sys.argv:
        sys.exit(download_models(recognition_settings()))
    print("usage: python -m lgagent.voice --download")
