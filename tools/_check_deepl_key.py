"""Report whether a DeepL key is configured (never prints the key)."""
from __future__ import annotations

import os
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def main() -> None:
    candidates = (
        ROOT / ".env",
        ROOT.parent / ".env",
        ROOT / "tools" / "deepl.env.example",
    )
    found = False
    for path in candidates:
        print("file", path.exists(), path.name)
        if not path.is_file():
            continue
        for raw in path.read_text(encoding="utf-8").splitlines():
            line = raw.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            key, _, val = line.partition("=")
            key = key.strip()
            val = val.strip().strip('"').strip("'")
            if key not in ("DEEPL_AUTH_KEY", "DEEPL_API_KEY"):
                continue
            if "xxxx" in val.lower() or not val:
                print(" ", key, "placeholder")
            else:
                print(" ", key, "present", "len=", len(val), "fx=", val.endswith(":fx"))
                found = True
    env_a = bool((os.environ.get("DEEPL_AUTH_KEY") or "").strip())
    env_b = bool((os.environ.get("DEEPL_API_KEY") or "").strip())
    print("environ DEEPL_AUTH_KEY", env_a)
    print("environ DEEPL_API_KEY", env_b)
    if not found and not env_a and not env_b:
        raise SystemExit("DeepL API key missing. Set DEEPL_AUTH_KEY (or DEEPL_API_KEY) in the environment or in KirafanWeb/.env — free keys look like xxxxxxxx:fx")


if __name__ == "__main__":
    main()
