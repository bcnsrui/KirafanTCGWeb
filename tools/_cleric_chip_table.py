"""Cleric (승려) effect-chip color tables for KO / EN / JA + diffs."""
from __future__ import annotations

import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]

KIND_KO = {
    "heal-single": "연두 (단일회복)",
    "heal-aoe": "연분홍 (광역회복)",
    "gauge": "연갈색 (게이지)",
    "draw": "하늘색 (드로우)",
    "status": "연보라 (상태이상)",
    "atk": "연빨강 (공격력)",
    "summon": "연주황 (소환)",
    "other": "연노랑 (기타)",
    "totteoki": "연빨강 (돗테오키)",
    "attack": "하늘색 (통상공격)",
}

END = re.compile(
    r"(?:\(?\s*|（\s*)?(?:배틀\s*페이즈\s*종료시|(?:自分の)?バトルフェイズ終了時|"
    r"At\s+the\s+end\s+of\s+(?:your\s+)?Battle\s*Phase|Battle\s*Phase\s*Ends?)\s*(?:\)|）)?",
    re.I,
)


def strip_deferred(text: str, card_desc: str = "") -> str:
    out = str(text or "")
    out = re.sub(END.pattern + r"[\s\S]*", "", out, flags=re.I)
    desc = str(card_desc or "")
    has_end = bool(END.search(desc))
    dm = re.search(END.pattern + r"\s*([^\n(（]+)", desc, flags=re.I)
    if dm:
        bonus = re.sub(r"\s+", " ", dm.group(1).strip()).replace("＋", "+").replace("－", "-")
        compound = bool(re.search(r"[,，、]|드로우|\bdraw\b|카드|부여|해제|회복|\bheal\b|攻撃|\batk\b", out, re.I))
        if bonus and compound:
            flex = re.escape(bonus)
            flex = flex.replace(r"\+", r"\s*\+\s*").replace(r"\-", r"\s*\-\s*")
            flex = re.sub(r"\\?\s+", r"\\s*", flex)
            out = re.sub(flex, " ", out, flags=re.I)
    if has_end:
        bonus_line = dm.group(1) if dm else ""
        end_is_draw = bool(re.search(r"드로우|draw|カードを.*引|ドロー", bonus_line, re.I))
        end_is_gauge = bool(re.search(r"게이지|gauge|ゲージ", bonus_line, re.I))
        label_deferred_draw = bool(
            re.search(r"(?:부여|해제|abnormals?|弱体|拘束|睡眠|不幸|空腹|孤立).{0,24}(?:드로우|draw|カードを)", out, re.I)
        ) or (
            bool(re.search(r"(?:드로우|draw|カードを).{0,12}$", out, re.I))
            and bool(re.search(r"부여|해제|abnormal|弱体|拘束|睡眠|不幸", out, re.I))
        )
        if end_is_draw or label_deferred_draw:
            out = re.sub(
                r"(?:\s|,|、)+?(?:드로우\s*\+?\s*\d*|draw\s*\d*\s*cards?|カードを\s*\d+\s*枚引[くく]?)\s*$",
                " ",
                out,
                flags=re.I,
            )
        if end_is_gauge:
            out = re.sub(
                r"(?:\s|,|、)+?(?:돗테오키\s*게이지\s*[+\-]?\s*\d*|increase(?:\s+the)?\s+totteoki\s*gauge(?:\s*by\s*\d+)?|"
                r"totteoki\s*gauge(?:\s*by)?\s*\d*|とっておきゲージ(?:を)?(?:\d+)?(?:増やす|増加|減らす)?)\s*$",
                " ",
                out,
                flags=re.I,
            )
    return re.sub(r"\s+", " ", out).strip()


def classify(s: str, card_desc: str = "") -> str:
    s = strip_deferred(s, card_desc)
    heal_aoe = bool(
        re.search(
            r"광역\s*회복|全体回復|area\s*heal|광역.*회복|회복.*광역|全体.*回復|all[-\s]?heal|"
            r"heal\s+to\s+all|all\s+allies|味方全体|아군\s*전체.*회복|회복.*아군\s*전체|全員回復",
            s,
            re.I,
        )
    ) or (
        bool(re.search(r"(?:광역|aoe|아군\s*전체|味方全体|\ball\s+allies\b)", s, re.I))
        and bool(re.search(r"회복|heal|回復|recover|리커버리|リカバリー", s, re.I))
    )
    heal_single = bool(
        re.search(
            r"단일\s*회복|単体回復|single\s*heal|단일.*회복|회복.*단일|単体.*回復|heal\s+to\s+a\s+single|single\s+ally",
            s,
            re.I,
        )
    ) or (
        bool(re.search(r"단일|単体|single", s, re.I))
        and bool(re.search(r"회복|heal|回復|recover|리커버리|リカバリー", s, re.I))
    ) or (
        bool(re.search(r"회복|heal|回復|recover|리커버리|リカバリー", s, re.I)) and not heal_aoe
    )
    has_heal = heal_aoe or heal_single
    is_cleanse = bool(
        re.search(
            r"상태이상\s*해제|状態異常を?(?:すべて)?解除|解除.*状態異常|clear\s+(?:all\s+)?abnormals|"
            r"remove\s+(?:all\s+)?(?:status|abnormal)",
            s,
            re.I,
        )
    ) or (
        bool(re.search(r"(?:상태이상|状態異常|abnormals?)", s, re.I))
        and bool(re.search(r"해제|解除|clear|cleanse|remove", s, re.I))
    )
    cleanse_aoe = is_cleanse and (
        bool(re.search(r"(?:광역|아군\s*전체|味方全体|all\s+allies|from\s+all\s+allies|全体の状態異常)", s, re.I))
        or bool(
            re.search(
                r"(?:아군\s*전체|味方全体|all\s+allies).{0,48}(?:상태이상|abnormal|状態異常)|"
                r"(?:상태이상|abnormal|状態異常).{0,48}(?:아군\s*전체|味方全体|all\s+allies|全体)",
                card_desc,
                re.I,
            )
        )
    )
    has_draw = bool(
        re.search(
            r"드로우|ドロー|\bdraws?\b|カードを\s*(?:\d+\s*枚)?引|draw\s+cards?|\+\s*\d+\s*draws?",
            s,
            re.I,
        )
    ) or bool(
        re.search(
            r"크리에메이트\s*\([^)]*속성\)\s*를\s*패에|サーチ|(?:속성).{0,20}패에|패에.{0,20}(?:속성)|"
            r"add\s+.*(?:attribute|creamate).*\s+to\s+(?:your\s+)?hand|手札に加",
            s,
            re.I,
        )
    )
    has_status = (not is_cleanse) and bool(
        re.search(
            r"상태이상|状態異常|abnormals?|\bstatus\b|경직|硬直|load\s*factor|stiff|나약함|약화|弱体|"
            r"weak(?:ness)?|침묵|沈黙|silence|혼란|混乱|confusion|불행|不幸|misfortune|unhappy|독|"
            r"고립|孤立|isolat(?:e|ion)|수면|睡眠|\bsleep\b|속박|束縛|拘束|paralysis|\bbind\b|배고픔|空腹|hunger",
            s,
            re.I,
        )
    )
    has_atk = bool(re.search(r"공격력|攻撃力|\batk\b|attack\s*power|攻撃力を|攻撃力アップ|atk\s*up", s, re.I)) or (
        bool(re.search(r"통상\s*공격|通常攻撃|normal\s*attack", s, re.I))
        and bool(re.search(r"(?:적\s*)?전체|全体|all\s+enemies|데미지|damage|횟수|回数|target(?:s)?\s+all", s, re.I))
    )
    has_summon = bool(
        re.search(
            r"배틀\s*존에\s*소환|バトルゾーンに召喚|summon\s+to\s+battle|battle\s*zone.*summon|소환.*배틀|バトル.*召喚",
            s,
            re.I,
        )
    ) or (
        bool(re.search(r"배틀\s*존|バトルゾーン|battle\s*zone", s, re.I))
        and bool(re.search(r"소환|召喚|summon", s, re.I))
    )
    has_gauge = bool(
        re.search(
            r"돗테오키\s*게이지|とっておき(?:」)?ゲージ|totteoki\s*gauge|特選ゲージ|特技ゲージ|秘蔵ゲージ|"
            r"必殺ゲージ|スペシャルゲージ|お宝ゲージ|秘策ゲージ|トッテオキゲージ|"
            r"(?:^|[^\u3040-\u30ff\u4e00-\u9fffa-z])ゲージ\s*[+\-＋－]",
            s,
            re.I,
        )
    ) and (
        bool(re.search(r"[+\-＋－]|증가|감소|減ら|増や|increase|decrease|上昇|低下|\+\d|\-\d|ゲージ増加|ゲージ減少", s, re.I))
        or bool(re.search(r"게이지를|ゲージを|gauge\s+by", s, re.I))
    )
    if has_draw:
        return "draw"
    if has_status:
        return "status"
    if has_atk:
        return "atk"
    if has_summon:
        return "summon"
    if has_gauge:
        return "gauge"
    if has_heal or is_cleanse:
        return "heal-aoe" if (heal_aoe or cleanse_aoe) else "heal-single"
    return "other"


def parse_effects(desc: str) -> list[tuple[str, str]]:
    desc = desc.replace("\r\n", "\n").replace("\r", "\n")
    out: list[tuple[str, str]] = []
    parts = re.split(r"\n(?=\[|\【)", desc.strip())
    for part in parts:
        part = part.strip()
        if not part:
            continue
        m = re.match(r"^(\[[^\]]+\]|【[^】]+】)\s*\n?(.*)$", part, re.S)
        if not m:
            continue
        header, body = m.group(1), m.group(2).strip()
        if re.search(r"패시브|Passive|パッシブ", header, re.I):
            continue
        if re.search(r"돗테오키 존|Totteoki Zone|とっておきゾーン|送られたとき", header, re.I):
            out.append((header, body or header))
            continue
        choices = re.findall(r"[①②③][:：]\s*([^\n①②③]+)", body)
        if choices:
            for i, ch in enumerate(choices):
                mark = "①②③"[i]
                out.append((f"{header} {mark}", ch.strip()))
            continue
        if body:
            out.append((header, body))
        else:
            out.append((header, header))
    return out


def classify_option(header: str, text: str, card_desc: str) -> str:
    """Classify like in-game chips: use effect/engine label text, not cost headers (추가 경직)."""
    # Cost headers pollute status via 경직/Stiff — strip for classification
    clean_header = re.sub(
        r"추가\s*경직[^\]】]*|extra\s*Stiff[^\]】]*|追加硬直[^\]】]*|,?\s*추가 경직\s*\d+\s*장?",
        "",
        header,
        flags=re.I,
    )
    # Circled choices / concrete effect lines: classify body only (matches engine string chips)
    if re.search(r"[①②③]", header) or not re.search(
        r"돗테오키 게이지|Totteoki Gauge|とっておきゲージ|Consume|스킬|Skill|Summon|召喚|スキル",
        clean_header,
        re.I,
    ):
        return classify(text, card_desc)
    # Block without choices: body only (ignore gauge/stiff header words for status)
    return classify(text, card_desc)


def load_clerics(lang: str) -> list[dict]:
    path = ROOT / "data" / ("cards.json" if lang == "ko" else f"{lang}/cards.json")
    cards = json.loads(path.read_text(encoding="utf-8"))["cards"]
    return [c for c in cards if c.get("class") == "승려"]


def table_for(lang: str) -> list[dict]:
    rows = []
    for c in load_clerics(lang):
        effects = parse_effects(c.get("desc") or "")
        for header, text in effects:
            kind = classify_option(header, text, c.get("desc") or "")
            rows.append(
                {
                    "id": c["id"],
                    "name": c["name"],
                    "header": header.replace("\n", " "),
                    "text": re.sub(r"\s+", " ", text)[:100],
                    "kind": kind,
                    "color": KIND_KO[kind],
                }
            )
    return rows


def main() -> None:
    tables = {lang: table_for(lang) for lang in ("ko", "en", "ja")}
    out_dir = ROOT / "tools"
    for lang, rows in tables.items():
        lines = [f"# 승려 효과 칩 색 ({lang.upper()})", ""]
        lines.append("| ID | 이름 | 슬롯 | 효과 요약 | kind | 색 |")
        lines.append("|---|---|---|---|---|---|")
        for r in rows:
            lines.append(
                f"| {r['id']} | {r['name']} | {r['header']} | {r['text']} | `{r['kind']}` | {r['color']} |"
            )
        path = out_dir / f"_cleric_chips_{lang}.md"
        path.write_text("\n".join(lines) + "\n", encoding="utf-8")
        print("wrote", path.name, "rows", len(rows))

    def key_rows(rows: list[dict]) -> dict[tuple, dict]:
        m = {}
        counts: dict[int, int] = {}
        for r in rows:
            counts[r["id"]] = counts.get(r["id"], 0) + 1
            m[(r["id"], counts[r["id"]])] = r
        return m

    ko_m, en_m, ja_m = key_rows(tables["ko"]), key_rows(tables["en"]), key_rows(tables["ja"])
    keys = sorted(set(ko_m) | set(en_m) | set(ja_m))
    diffs = []
    for k in keys:
        ko, en, ja = ko_m.get(k), en_m.get(k), ja_m.get(k)
        kinds = {
            "ko": ko["kind"] if ko else None,
            "en": en["kind"] if en else None,
            "ja": ja["kind"] if ja else None,
        }
        if len({v for v in kinds.values() if v}) > 1 or None in kinds.values():
            diffs.append(
                {
                    "id": k[0],
                    "slot": k[1],
                    "ko_name": ko["name"] if ko else "—",
                    "ko": f"{kinds['ko']} | {ko['header'] if ko else '—'} | {ko['text'] if ko else '—'}",
                    "en": f"{kinds['en']} | {en['header'] if en else '—'} | {en['text'] if en else '—'}",
                    "ja": f"{kinds['ja']} | {ja['header'] if ja else '—'} | {ja['text'] if ja else '—'}",
                }
            )

    diff_path = out_dir / "_cleric_chips_diff.md"
    dlines = ["# 승려 칩 색 언어 차이", "", f"차이 {len(diffs)}건", ""]
    for d in diffs:
        dlines.append(f"## {d['id']} #{d['slot']} ({d['ko_name']})")
        dlines.append(f"- KO: `{d['ko']}`")
        dlines.append(f"- EN: `{d['en']}`")
        dlines.append(f"- JA: `{d['ja']}`")
        dlines.append("")
    if not diffs:
        dlines.append("차이 없음.")
    diff_path.write_text("\n".join(dlines) + "\n", encoding="utf-8")
    print("wrote", diff_path.name, "diffs", len(diffs))

    print("\n===== KO =====")
    for r in tables["ko"]:
        print(f"{r['id']} {r['name']}: [{r['color']}] {r['header']} :: {r['text']}")
    print("\n===== DIFFS =====")
    for d in diffs:
        print(d["id"], "#", d["slot"], d["ko_name"])
        print("  KO", d["ko"])
        print("  EN", d["en"])
        print("  JA", d["ja"])


if __name__ == "__main__":
    main()
