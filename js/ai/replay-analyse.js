/* Build a 6_분석.txt-style report from a replay that has evals (+ frames/decks). */
import { unpack } from "../replays.js";
import { CLASS_NAMES, CLASS_RACES, loadAI } from "./data.js";
import { classLabel, t } from "../ui-i18n.js?v=analyseI18n4";
import { engineDataUrl, getLang } from "../lang.js";
import { loadJson } from "../local-assets.js";

const MISTAKE_PROB = 0.9;
const DECIDED = 15;
const SEAT_RE = /\d+번 자리, /;

const PHASE_KEYS = {
  "드로우": "analyse.phase.draw",
  "스탠바이": "analyse.phase.standby",
  "메인": "analyse.phase.main",
  "메인2": "analyse.phase.main2",
  "배틀 개시": "analyse.phase.battleStart",
  "배틀 스텝": "analyse.phase.battleStep",
  "데미지 스텝": "analyse.phase.damageStep",
  "데미지 계산": "analyse.phase.damageCalc",
  "배틀 종료": "analyse.phase.battleEnd",
  "엔드": "analyse.phase.end",
};

/** @type {{ lang: string, nameByCode: Map<number,string>, namePairs: [string,string][], strPairs: [string,string][] } | null} */
let localeMaps = null;

function normalizeWs(s) {
  return String(s || "").replace(/\r\n|\r|\n/g, " ").replace(/\s+/g, " ").trim();
}

async function ensureLocaleMaps() {
  const lang = getLang();
  if (localeMaps && localeMaps.lang === lang) return localeMaps;
  const ko = await loadJson("data/engine.json");
  const loc = lang === "ko" ? ko : await loadJson(engineDataUrl());
  const nameByCode = new Map();
  const koNameToLoc = new Map();
  const koStrToLoc = new Map();
  for (const [code, c] of Object.entries(ko.cards || {})) {
    const id = Number(code);
    const lc = loc.cards?.[code] || c;
    const locName = lc.name || c.name || "";
    if (locName) nameByCode.set(id, locName);
    if (c.name && locName && c.name !== locName) koNameToLoc.set(c.name, locName);
    const ks = c.strings || [];
    const ls = lc.strings || [];
    for (let i = 0; i < ks.length; i++) {
      const a = normalizeWs(ks[i]);
      const b = normalizeWs(ls[i]);
      if (a && b && a !== b) koStrToLoc.set(a, b);
    }
  }
  const byLen = (a, b) => b[0].length - a[0].length;
  localeMaps = {
    lang,
    nameByCode,
    namePairs: [...koNameToLoc.entries()].sort(byLen),
    strPairs: [...koStrToLoc.entries()].sort(byLen),
  };
  return localeMaps;
}

function cardName(code, fallback = "") {
  const n = Number(code) || 0;
  if (n && localeMaps?.nameByCode.has(n)) return localeMaps.nameByCode.get(n);
  return fallback || (n ? String(n) : "");
}

function swapNames(text) {
  let s = String(text || "");
  if (!localeMaps || localeMaps.lang === "ko") return s;
  for (const [ko, loc] of localeMaps.namePairs) s = s.split(ko).join(loc);
  return s;
}

function swapStrings(text) {
  let s = String(text || "");
  if (!localeMaps || localeMaps.lang === "ko") return s;
  const apply = (src) => {
    let out = src;
    for (const [ko, loc] of localeMaps.strPairs) {
      if (out.includes(ko)) out = out.split(ko).join(loc);
    }
    return out;
  };
  const direct = apply(s);
  if (direct !== s) return direct;
  // 리플레이 로그는 개행이 공백으로 합쳐진 채 저장되는 경우가 많음
  const norm = normalizeWs(s);
  const viaNorm = apply(norm);
  return viaNorm !== norm ? viaNorm : s;
}

/** 엔진에 없는 남은 한국어 게임 용어 */
function leftoverTerms(text) {
  let s = String(text || "");
  if (!localeMaps || localeMaps.lang === "ko") return s;
  const pairs = [
    ["돗테오키 존 효과", t("duel.dotteZoneEffect")],
    ["돗테오키 존", t("game.dotteZone")],
    ["돗테오키 게이지", t("game.dotteGauge")],
    ["돗테오키 효과", `${t("game.dotteTitle")}${localeMaps.lang === "ja" ? "の効果" : localeMaps.lang === "en" ? " effect" : " 효과"}`],
    ["돗테오키", t("game.dotteTitle")],
    ["성전 레벨", t("game.sanctuaryLevel")],
    ["성채석 한도", t("game.stoneLimit")],
    ["성전", t("game.sanctuary")],
    ["마을", t("game.village")],
    ["배틀 존", t("game.battleZone")],
    ["서포트 존", t("game.supportZone")],
    ["통상 공격", t("duel.normalAttack")],
    ["통상공격", t("duel.normalAttack")],
  ];
  for (const [ko, loc] of pairs) s = s.split(ko).join(loc);
  // 단독 "효과"만 (효과발동 등은 제외)
  s = s.replace(/(?<![가-힣A-Za-z0-9])효과(?![가-힣A-Za-z0-9])/g, t("duel.effect"));
  return s;
}

function localizeBody(text) {
  return leftoverTerms(swapNames(swapStrings(text)));
}

function firstSeat() {
  return t("coin.first");
}

function secondSeat() {
  return t("coin.second");
}

function seatLabel(p) {
  return p === 0 ? firstSeat() : secondSeat();
}

/** 예: 선공 포도 */
function seatWho(p, nicks) {
  const nick = nicks?.[p];
  const seat = seatLabel(p);
  return nick ? `${seat} ${nick}` : seat;
}

function whose(nick) {
  return t("analyse.whose", { name: nick });
}

function turnWord(n) {
  return t("replay.turns", { n });
}

function phaseLabel(ph) {
  const key = PHASE_KEYS[String(ph || "").trim()];
  return key ? t(key) : String(ph || "");
}

function noopSuffix() {
  if (localeMaps?.lang === "ja") return " (変化なし)";
  if (localeMaps?.lang === "en") return " (no change)";
  return " (변화 없음)";
}

/** 분석용 옵션 표기 (저장은 한국어 kind · 표시는 UI 언어 + 로컬 카드명/효과문) */
function displayOpt(text, code = 0) {
  const raw = String(text || "").trim();
  if (/^체인안함|^대응 안함/.test(raw)) return t("analyse.opt.noCounter");
  if (/^배틀페이즈로$/.test(raw)) return t("analyse.opt.toBattle");
  if (/^엔드페이즈로$/.test(raw)) return t("analyse.opt.toEnd");
  if (/^메인2로$/.test(raw)) return t("analyse.opt.toMain2");
  if (/^선택완료$/.test(raw)) return localeMaps?.lang === "ja" ? "選択完了" : localeMaps?.lang === "en" ? "Confirm" : "선택완료";

  const rules = [
    [/^체인발동\s+|^추가 발동\s+/, "analyse.opt.extraActivate"],
    [/^효과발동\s+/, "analyse.opt.activate"],
    [/^통상공격\s+/, null],
    [/^카드선택\s+/, "analyse.opt.cardPick"],
    [/^일반소환\s+/, "analyse.opt.normalSummon"],
    [/^소환\s+/, "analyse.opt.summon"],
    [/^마함세트\s+/, "analyse.opt.spellSet"],
    [/^세트\s+/, "analyse.opt.set"],
    [/^돗테오키\s+/, "game.dotteTitle"],
    [/^효과사용:예(?:\s+|$)/, "duel.yes"],
    [/^효과사용:(?:아니요|아니오)(?:\s+|$)/, "duel.no"],
    [/^예(?:\s+|$)/, "duel.yes"],
    [/^(?:아니요|아니오)(?:\s+|$)/, "duel.no"],
    [/^취소(?:\s+|$)/, "common.cancel"],
  ];
  let head = "";
  let rest = raw;
  for (const [re, key] of rules) {
    if (!re.test(raw)) continue;
    head = key === "game.dotteTitle" ? t("game.dotteTitle") : (key ? t(key) : t("duel.normalAttack"));
    rest = raw.replace(re, "").trim();
    break;
  }
  if (!head) return localizeBody(raw);

  const noop = /\(변화 없음\)/.test(rest);
  rest = rest.replace(/\s*\(변화 없음\)\s*$/, "").trim();
  const br = rest.match(/^(.*?)\s*\[([^\]]*)\]\s*$/);
  let namePart = (br ? br[1] : rest).trim();
  let descPart = br ? br[2].trim() : "";
  const loc = cardName(code);
  namePart = loc || localizeBody(namePart);
  if (descPart) descPart = localizeBody(descPart);

  let out = head;
  if (namePart) out += ` ${namePart}`;
  if (descPart) out += ` [${descPart}]`;
  if (noop) out += noopSuffix();
  return out;
}

function localizeLogLine(line) {
  const s = String(line || "");
  let m;
  if ((m = s.match(/^──\s*(\d+)턴\s*·\s*(.+?)\s*──$/))) {
    const rawWho = m[2].trim();
    const who = /상대/.test(rawWho) ? t("game.oppTurn")
      : /내\s*턴|나의\s*턴/.test(rawWho) ? t("game.myTurn")
        : localizeBody(rawWho);
    return t("log.turnBanner", { n: m[1], who });
  }
  if ((m = s.match(/^(드로우|스탠바이|메인|배틀 종료|배틀|엔드)\s*페이즈$/))) {
    const key = m[1];
    const phase = localeMaps?.lang === "en"
      ? ({ 드로우: "Draw", 스탠바이: "Standby", 메인: "Main", 배틀: "Battle", "배틀 종료": "Battle End", 엔드: "End" })[key]
      : localeMaps?.lang === "ja"
        ? ({ 드로우: "ドロー", 스탠바이: "スタンバイ", 메인: "メイン", 배틀: "バトル", "배틀 종료": "バトル終了", 엔드: "エンド" })[key]
        : key;
    return t("log.phase", { phase });
  }
  if ((m = s.match(/^(.+?):\s*카드\s*(\d+)장\s*드로우$/))) {
    return t("log.draw", { who: m[1], n: m[2] });
  }
  if ((m = s.match(/^(.+?):\s*(.+?)\s*등장$/))) {
    return t("log.appear", { who: m[1], name: localizeBody(m[2]) });
  }
  if ((m = s.match(/^(.+?):\s*(.+?)(?:\s*\((\d+)장\))?\s*성전에 넣음$/))) {
    const count = m[3] ? t("log.cardsParen", { n: m[3] }) : "";
    return t("log.toSanctuary", { who: m[1], names: localizeBody(m[2]), count });
  }
  if ((m = s.match(/^(.+?):\s*(.+?)\s*쓰러짐$/))) {
    return t("log.fallen", { who: m[1], name: localizeBody(m[2]) });
  }
  if ((m = s.match(/^(.+?):\s*(.+?)\s*돗테오키 존으로$/))) {
    return t("log.toDotte", { who: m[1], name: localizeBody(m[2]) });
  }
  if ((m = s.match(/^(.+?):\s*(.+?)이\(가\)\s*(.+?)에게\s*통상\s*공격했습니다\.?$/))) {
    return `${m[1]}: ${t("duel.attackOne", {
      name: localizeBody(m[2]),
      target: localizeBody(m[3]),
    })}`;
  }
  if ((m = s.match(/^(.+?):\s*(.+?)이\(가\)\s*통상\s*공격했습니다\.?$/))) {
    return `${m[1]}: ${t("duel.attackAll", {
      name: localizeBody(m[2]),
    })}`;
  }
  if ((m = s.match(/^(.+?):\s*(.+?)이\(가\)\s*(.+?)에게\s*(.+?)을\(를\)\s*사용했습니다\.?$/))) {
    return `${m[1]}: ${t("duel.usedOn", {
      name: localizeBody(m[2]),
      target: localizeBody(m[3]),
      what: localizeBody(m[4]),
    })}`;
  }
  if ((m = s.match(/^(.+?):\s*(.+?)이\(가\)\s*(.+?)을\(를\)\s*사용했습니다\.?$/))) {
    return `${m[1]}: ${t("duel.used", {
      name: localizeBody(m[2]),
      what: localizeBody(m[3]),
    })}`;
  }
  if ((m = s.match(/^(승리!|패배!)\s*-\s*(.+)$/))) {
    const head = m[1] === "승리!" ? t("duel.win") : t("duel.resultLoss");
    return `${head} - ${localizeBody(m[2])}`;
  }
  if (s === "상대가 서포트를 사용해 배틀 페이즈가 계속됩니다") return t("log.mySupportContinue");
  if (s === "서포트를 사용해 상대의 배틀 페이즈가 계속됩니다") return t("log.mySupportContinueSelf");
  if ((m = s.match(/^선공:\s*(.+)$/))) return t("log.firstPlayer", { who: localizeBody(m[1]) });
  return localizeBody(s);
}

function howToRead() {
  return [
    t("analyse.howTo.title"),
    t("analyse.howTo.sanctuary", {
      sanctuaryLevel: t("game.sanctuaryLevel"),
      truthHand: t("game.truthHand"),
    }),
    t("analyse.howTo.stones", { stoneLimit: t("game.stoneLimit") }),
    t("analyse.howTo.zones", {
      battleZone: t("game.battleZone"),
      supportZone: t("game.supportZone"),
    }),
    t("analyse.howTo.handLimit", { village: t("game.village") }),
    t("analyse.howTo.damage"),
    t("analyse.howTo.winrate", { first: firstSeat() }),
    t("analyse.howTo.model"),
  ].join("\n");
}

function p0Win(rec) {
  return rec.p === 0 ? rec.v : 100 - rec.v;
}

function nickOf(replay) {
  if (Array.isArray(replay.nicks) && replay.nicks.length >= 2) {
    return [String(replay.nicks[0] || firstSeat()), String(replay.nicks[1] || secondSeat())];
  }
  const vs = Number(replay.viewerSeat);
  const me = replay.decks?.me?.name || t("game.me");
  const op = replay.decks?.op?.name || t("game.opp");
  if (vs === 1) return [op, me];
  return [me, op];
}

function deckLines(db, main) {
  const counts = {};
  for (const c of main || []) {
    const code = Number(c) || 0;
    if (!code) continue;
    counts[code] = (counts[code] || 0) + 1;
  }
  const by = {};
  for (const [code, n] of Object.entries(counts).sort((a, b) => Number(a[0]) - Number(b[0]))) {
    const card = db.get(Number(code));
    const k = card ? card.class_index : 9;
    const name = cardName(code, card?.name || code);
    (by[k] ||= []).push(`${name} x${n}`);
  }
  const out = [];
  for (const k of Object.keys(by).map(Number).sort((a, b) => a - b)) {
    const raw = k < CLASS_RACES.length ? CLASS_NAMES[CLASS_RACES[k]] : null;
    const label = raw ? classLabel(raw) : t("analyse.otherClass");
    out.push(t("analyse.classLine", { cls: label, n: by[k].length, list: by[k].join(", ") }));
  }
  return out;
}

function sideFromFrame(side, who) {
  if (!side) {
    return {
      who,
      sanctuaryLevel: 0, fieldLevel: 0, limit: 0, dotte: 0, handCount: 0, deck: 0, village: 0,
      battle: [], support: [], hand: [], fallen: [],
    };
  }
  return {
    who,
    sanctuaryLevel: side.sanctuaryLevel ?? 0,
    fieldLevel: side.fieldLevel ?? 0,
    limit: side.limit ?? 0,
    dotte: Array.isArray(side.dotte) ? side.dotte.length : (side.dotte ?? 0),
    handCount: Array.isArray(side.hand) ? side.hand.length : (side.hand ?? 0),
    deck: side.deck ?? 0,
    village: Array.isArray(side.village) ? side.village.length : (side.village ?? 0),
    battle: (side.battle || []).filter(Boolean),
    support: (side.support || []).filter(Boolean),
    hand: Array.isArray(side.hand) ? side.hand : [],
    fallen: side.fallen || [],
  };
}

function formatSide(s, db) {
  const nameOf = (code) => {
    if (typeof code === "number") return cardName(code, db.get(code)?.name || code);
    if (code && typeof code === "object" && code.code != null) {
      return cardName(code.code, db.get(code.code)?.name || code.code);
    }
    return localizeBody(String(code));
  };
  const battle = (s.battle || []).map((b) => {
    if (typeof b === "string") return localizeBody(b);
    const nm = cardName(b.id, db.get(b.id)?.name || b.id || "?");
    return t("analyse.unitStats", { name: nm, atk: b.atk ?? "?", hp: b.hp ?? "?", maxHp: b.maxHp ?? "?" });
  });
  const support = (s.support || []).map((c) => (typeof c === "number" ? nameOf(c) : nameOf(c)));
  const hand = Array.isArray(s.hand) && s.hand.length
    ? s.hand.map(nameOf).join(", ")
    : (s.handCount ? t("analyse.handCount", { n: s.handCount }) : "-");
  const fallen = (s.fallen || []).map(nameOf);
  return [
    t("analyse.sideStats", {
      who: s.who,
      sanctuaryLevel: t("game.sanctuaryLevel"),
      sanctuary: s.sanctuaryLevel,
      stoneLimit: t("game.stoneLimit"),
      stones: `${s.fieldLevel}/${s.limit}`,
      dotteGauge: t("game.dotteGauge"),
      dotte: s.dotte,
      hand: t("game.handPile"),
      handCount: s.handCount,
      deck: t("game.deckPile"),
      deckCount: s.deck,
      village: t("game.village"),
      villageCount: s.village,
    }),
    t("analyse.sideBattle", {
      battleZone: t("game.battleZone"),
      list: battle.join(", ") || "-",
    }),
    t("analyse.sideSupportHand", {
      support: support.join(", ") || "-",
      hand: t("game.handPile"),
      handList: hand,
    }),
    t("analyse.sideFallen", {
      sanctuary: t("game.sanctuary"),
      list: fallen.join(", ") || "-",
    }),
  ];
}

function trivial(rec) {
  if (rec.c == null || rec.b == null || rec.c === rec.b) return true;
  const a = rec.o[rec.c] || "";
  const b = rec.o[rec.b] || "";
  if (a.replace(SEAT_RE, "") === b.replace(SEAT_RE, "")) return true;
  if (/^(체인발동|추가 발동)/.test(a) && /^(체인발동|추가 발동)/.test(b) && !a.includes("[") && !b.includes("[")) return true;
  return false;
}

function summaryLines(recs, falls, winner, nicks, turnsPlayed) {
  const nick0 = nicks[0];
  const first = firstSeat();
  const result = winner === 0 || winner === 1
    ? t("analyse.summary.winOf", { name: nicks[winner] })
    : t("analyse.summary.draw");
  const out = [
    t("analyse.summary.title"),
    t("analyse.summary.result", { result, turns: turnWord(turnsPlayed) }),
  ];
  const endWin = winner === 0 ? 100 : (winner === 1 ? 0 : 50);
  if (!recs.length) return out;

  const top = recs.reduce((a, r) => (p0Win(r) > p0Win(a) ? r : a), recs[0]);
  out.push(t("analyse.summary.peakWin", {
    first, turn: top.t, pct: p0Win(top).toFixed(0),
  }));

  const starts = {};
  for (const r of recs) {
    if (starts[r.t] == null) starts[r.t] = p0Win(r);
  }
  const turns = Object.keys(starts).map(Number).sort((a, b) => a - b);
  const swings = [];
  for (let i = 0; i < turns.length; i++) {
    const tn = turns[i];
    const after = i + 1 < turns.length ? starts[turns[i + 1]] : endWin;
    swings.push([after - starts[tn], tn, starts[tn], after]);
  }
  out.push(t("analyse.summary.swingTitle", { first }));
  for (const [d, tn, a, b] of swings.sort((x, y) => x[0] - y[0]).slice(0, 3)) {
    if (d >= 0) break;
    const lost = (falls[tn] || []).filter((f) => f.p === 0).map((f) => localizeBody(f.name));
    const won = (falls[tn] || []).filter((f) => f.p === 1).map((f) => localizeBody(f.name));
    out.push(t("analyse.summary.swingLine", {
      turn: tn,
      a: a.toFixed(0),
      b: b.toFixed(0),
      whose0: whose(nick0),
      whose1: whose(nicks[1]),
      lost: lost.join(", ") || "-",
      won: won.join(", ") || "-",
    }));
  }

  const found = [];
  for (let i = 0; i < recs.length; i++) {
    const r = recs[i];
    const pbest = (r.pr[r.b] || 0) / 100;
    if (r.c == null || r.b === r.c || pbest < MISTAKE_PROB) continue;
    const w = p0Win(r);
    if (!(DECIDED <= w && w <= 100 - DECIDED) || trivial(r)) continue;
    const after = i + 1 < recs.length ? p0Win(recs[i + 1]) : endWin;
    found.push([after - w, i, r, after]);
  }
  out.push(t("analyse.summary.mistakes", {
    pct: 100 * MISTAKE_PROB, n: found.length, first,
  }));
  for (const [, , r, after] of found.sort((a, b) => a[0] - b[0] || a[1] - b[1]).slice(0, 8)) {
    const pc = r.pr[r.b] ?? 0;
    out.push(t("analyse.summary.mistakeLine", {
      turn: r.t,
      phase: phaseLabel(r.ph),
      nick: nicks[r.p] || seatLabel(r.p),
      chosen: displayOpt(r.o[r.c] || "?", r.cd?.[r.c]),
      best: displayOpt(r.o[r.b] || "?", r.cd?.[r.b]),
      bestPct: pc,
      first,
      before: p0Win(r).toFixed(0),
      after: after.toFixed(0),
    }));
  }
  return out;
}

function absSide(state, viewerSeat, absP) {
  if (!state) return null;
  if (viewerSeat === absP) return state.me;
  return state.op;
}

function absTurnPlayer(st, viewerSeat) {
  const tp = st?.turnPlayer;
  if (tp === 0 || tp === 1) return tp;
  if (tp === "me") return Number(viewerSeat) || 0;
  if (tp === "op") return 1 - (Number(viewerSeat) || 0);
  return 0;
}

function parseFalls(lines, nicks, turn, falls) {
  for (const line of lines || []) {
    const m = String(line).match(/^(.+?):\s*(.+?)\s*(?:쓰러짐|fell|倒れた)/i)
      || String(line).match(/^(.+?):\s*(.+?)\s*쓰러짐/);
    if (!m) continue;
    const who = m[1].trim();
    const name = m[2].trim();
    let p = nicks[0] === who || who.includes("나") || who.includes("선공") || who.includes("先攻") ? 0
      : nicks[1] === who || who.includes("상대") || who.includes("후공") || who.includes("後攻") ? 1 : -1;
    if (p < 0) {
      if (who === nicks[0]) p = 0;
      else if (who === nicks[1]) p = 1;
      else p = 0;
    }
    (falls[turn] ||= []).push({ p, name });
  }
}

function banner(label) {
  return `${"=".repeat(20)} ${label} ${"=".repeat(20)}`;
}

/**
 * @param {object} replay
 * @returns {Promise<string>}
 */
export async function formatAnalysis(replay) {
  if (!Array.isArray(replay.evals) || !replay.evals.length) {
    throw new Error(t("replay.aiAnalyseMissing"));
  }
  await ensureLocaleMaps();
  const { db } = await loadAI();
  const nicks = nickOf(replay);
  const viewerSeat = Number(replay.viewerSeat) || 0;
  const winner = replay.winner === 0 || replay.winner === 1 ? replay.winner
    : (String(replay.result || "").includes("승") || String(replay.result || "").includes("Victory") || String(replay.result || "").includes("勝利")
      ? viewerSeat
      : (String(replay.result || "").includes("패") || String(replay.result || "").includes("항복")
        || String(replay.result || "").includes("Defeat") || String(replay.result || "").includes("敗北")
        || String(replay.result || "").includes("Surrender")
        ? 1 - viewerSeat : null));
  const modelUpdate = replay.modelUpdate ?? "?";
  const recs = replay.evals;
  const turnsPlayed = replay.turns || Math.max(...recs.map((r) => r.t), 0);
  const first = firstSeat();

  const deck0 = viewerSeat === 0 ? replay.decks?.me : replay.decks?.op;
  const deck1 = viewerSeat === 0 ? replay.decks?.op : replay.decks?.me;

  let out = [
    t("analyse.replayLine", { id: replay.id }),
    t("analyse.modelLine", { update: modelUpdate }),
    t("analyse.seatsLine", {
      first, second: secondSeat(), nick0: nicks[0], nick1: nicks[1],
    }),
    "",
    howToRead(),
    "",
  ];

  const { states, lines } = unpack(replay);
  const falls = {};
  const body = [];
  let lastTurn = -1;

  for (let i = 0; i < states.length; i++) {
    const st = states[i];
    const turn = st?.turn ?? 0;
    if (turn !== lastTurn && turn > 0) {
      lastTurn = turn;
      const tp = absTurnPlayer(st, viewerSeat);
      body.push("");
      body.push(banner(t("analyse.turnHeader", {
        turn: turnWord(turn),
        who: seatWho(tp, nicks),
      })));
      for (const p of [0, 1]) {
        const raw = absSide(st, viewerSeat, p);
        body.push(...formatSide(sideFromFrame(raw, seatWho(p, nicks)), db));
      }
    }
    parseFalls(lines[i], nicks, turn, falls);
    for (const line of lines[i] || []) {
      if (/턴|Turn|ターン/.test(line) && /배너|의 턴|Turn|のターン/i.test(line)) continue;
      body.push(`    · ${localizeLogLine(line)}`);
    }
  }

  const decisionBlocks = {};
  for (const r of recs) {
    const nick = nicks[r.p] || seatLabel(r.p);
    const chosenText = displayOpt(r.o[r.c] || "?", r.cd?.[r.c]);
    const win = p0Win(r);
    const pc = r.pr[r.c] ?? 0;
    let line = t("analyse.decision", {
      nick,
      phase: phaseLabel(r.ph),
      chosen: chosenText,
      pct: pc,
      first,
      win: win.toFixed(0),
    });
    if (r.b !== r.c && (r.pr[r.b] || 0) > 50) {
      line += t("analyse.modelPreferred", {
        best: displayOpt(r.o[r.b] || "?", r.cd?.[r.b]),
        bestPct: r.pr[r.b],
        pct: pc,
      });
    } else {
      const others = r.pr
        .map((p, i) => [p, i])
        .filter(([p, i]) => i !== r.c && p >= 3)
        .sort((a, b) => b[0] - a[0])
        .slice(0, 3);
      if (others.length) {
        line += t("analyse.otherCandidates", {
          list: others.map(([p, i]) => `${displayOpt(r.o[i], r.cd?.[i])} ${p}%`).join(", "),
        });
      }
    }
    (decisionBlocks[r.t] ||= []).push(line);
  }

  const rebuilt = [];
  const turnStarts = [];
  for (let i = 0; i < body.length; i++) {
    const m = body[i].match(/^=+ .+?(\d+)/);
    if (m && /={5,}/.test(body[i])) turnStarts.push({ i, t: Number(m[1]) });
  }
  // Prefer turn number from Korean/EN/JA turnWord patterns inside banner
  turnStarts.length = 0;
  for (let i = 0; i < body.length; i++) {
    if (!/^=+/.test(body[i])) continue;
    const m = body[i].match(/(\d+)/);
    if (m) turnStarts.push({ i, t: Number(m[1]) });
  }
  if (!turnStarts.length) {
    for (const tn of Object.keys(decisionBlocks).map(Number).sort((a, b) => a - b)) {
      rebuilt.push("");
      rebuilt.push(banner(t("analyse.turnOnly", { turn: turnWord(tn) })));
      rebuilt.push(...(decisionBlocks[tn] || []));
    }
  } else {
    for (let s = 0; s < turnStarts.length; s++) {
      const { i, t: tn } = turnStarts[s];
      const end = s + 1 < turnStarts.length ? turnStarts[s + 1].i : body.length;
      let j = i;
      rebuilt.push(body[j++]);
      while (j < end && body[j] && !body[j].startsWith("    ·")) {
        rebuilt.push(body[j++]);
      }
      const events = [];
      while (j < end) {
        if (body[j].startsWith("    ·")) events.push(body[j]);
        j++;
      }
      rebuilt.push(...(decisionBlocks[tn] || []));
      rebuilt.push(...events);
      delete decisionBlocks[tn];
    }
    for (const tn of Object.keys(decisionBlocks).map(Number).sort((a, b) => a - b)) {
      rebuilt.push("");
      rebuilt.push(banner(t("analyse.turnDecisions", { turn: turnWord(tn) })));
      rebuilt.push(...decisionBlocks[tn]);
    }
  }

  const curve = [];
  for (const r of recs) curve.push([r.t, p0Win(r)]);
  const summary = ["", t("analyse.winrateFlow", { first })];
  for (const tn of [...new Set(curve.map(([tt]) => tt))].sort((a, b) => a - b)) {
    const v = curve.filter(([tt]) => tt === tn).map(([, w]) => w);
    summary.push(t("analyse.winrateTurn", {
      turn: String(tn).padStart(2),
      a: v[0].toFixed(0).padStart(3),
      b: v[v.length - 1].toFixed(0).padStart(3),
    }));
  }

  const core = summaryLines(recs, falls, winner, nicks, turnsPlayed);
  out = out.concat(core, summary, [""]);
  out.push(t("analyse.deckOf", { who: seatWho(0, nicks) }));
  out.push(...deckLines(db, deck0?.main));
  out.push(t("analyse.deckOf", { who: seatWho(1, nicks) }));
  out.push(...deckLines(db, deck1?.main));
  out.push(...rebuilt);

  const wtxt = winner === 0 || winner === 1
    ? t("analyse.summary.winOf", { name: nicks[winner] })
    : t("analyse.summary.draw");
  out.push("");
  out.push(t("analyse.endLine", { turns: turnWord(turnsPlayed), result: wtxt }));
  if (states.length) {
    const last = states[states.length - 1];
    for (const p of [0, 1]) {
      const raw = absSide(last, viewerSeat, p);
      out.push(...formatSide(sideFromFrame(raw, seatWho(p, nicks)), db));
    }
  }
  return `${out.join("\n")}\n`;
}

export function downloadAnalysisText(text, replay) {
  const blob = new Blob([text], { type: "text/plain;charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `${replay.id || "replay"}${t("analyse.fileSuffix")}.txt`;
  a.click();
  URL.revokeObjectURL(a.href);
}
