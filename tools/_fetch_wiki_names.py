"""Fetch character name list from wiki.kirafan.moe for glossary checks."""
from __future__ import annotations

import json
import re
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "tools" / "_wiki_NamedList.json"
UA = {"User-Agent": "Mozilla/5.0 (compatible; KirafanEdo/1.0)"}

JS_URLS = [
    "https://wiki.kirafan.moe/js/app.ccb68acc.js",
    "https://wiki.kirafan.moe/js/chunk-vendors.23a8fac3.js",
    "https://wiki.kirafan.moe/js/chunk-0b58b102.6229287e.js",
    "https://wiki.kirafan.moe/js/chunk-23a9835e.8e04fd24.js",
    "https://wiki.kirafan.moe/js/chunk-07da0efa.5f9c99bf.js",
    "https://wiki.kirafan.moe/js/chunk-63b3eea6.7155739a.js",
    "https://wiki.kirafan.moe/js/chunk-3abcb72c.9907f2d9.js",
    "https://wiki.kirafan.moe/js/chunk-3c12eb82.b1d9c4fc.js",
    "https://wiki.kirafan.moe/js/chunk-9df3d952.943329c4.js",
    "https://wiki.kirafan.moe/js/chunk-68450e5a.bcd597e9.js",
    "https://wiki.kirafan.moe/js/chunk-9f1c197a.2517c146.js",
]


def get(url: str) -> bytes:
    req = urllib.request.Request(url, headers=UA)
    with urllib.request.urlopen(req, timeout=90) as r:
        return r.read()


def main() -> None:
    found_urls: list[str] = []
    for url in JS_URLS:
        try:
            body = get(url).decode("utf-8", "replace")
        except Exception as e:
            print("fail", url, e)
            continue
        print("js", url.split("/")[-1], "len", len(body))
        for pat in [
            r"https?://[^\"'\\s]+Named[^\"'\\s]*",
            r"[\"']([^\"']*NamedList[^\"']*)[\"']",
            r"[\"']([^\"']*namedlist[^\"']*)[\"']",
            r"https?://[^\"'\\s]+(?:masterdata|MasterData|/master/)[^\"'\\s]*",
            r"[\"'](https?://asset\.kirafan[^\"']+)[\"']",
            r"m_FullName",
            r"m_NickName",
            r"NamedType",
        ]:
            hits = re.findall(pat, body, flags=re.I)
            if hits:
                uniq = []
                for h in hits:
                    if h not in uniq:
                        uniq.append(h)
                print(" ", pat[:50], len(uniq), uniq[:12])
                for h in uniq:
                    if isinstance(h, str) and ("http" in h or h.endswith(".json") or "Named" in h):
                        found_urls.append(h)

    # Also try master page chunks that might lazy-load
    for extra in [
        "https://asset.kirafan.cn/master/NamedList.json",
        "https://asset.kirafan.cn/masterdata/NamedList.json",
        "https://asset.kirafan.cn/NamedList.json",
        "https://cdn.jsdelivr.net/gh/kirafan/wiki@master/public/NamedList.json",
    ]:
        found_urls.append(extra)

    tried = set()
    for url in found_urls:
        if not url.startswith("http") or url in tried:
            continue
        tried.add(url)
        try:
            data = get(url)
        except Exception as e:
            print("url_fail", url, type(e).__name__)
            continue
        print("OK", url, len(data))
        text = data.decode("utf-8", "replace")
        if text.lstrip().startswith("{") or text.lstrip().startswith("["):
            parsed = json.loads(text)
            OUT.write_text(json.dumps(parsed, ensure_ascii=False), encoding="utf-8")
            print("wrote", OUT)
            return
        OUT.write_bytes(data)
        print("wrote_raw", OUT)
        return

    # Fallback: scrape visible character names from wiki characters page HTML is SPA —
    # dump names via a minimal extract from app if embedded.
    raise SystemExit("NamedList not found")


if __name__ == "__main__":
    main()
