/* Score every decision during a live duel for replay analysis (no re-sim later). */
import {
  loadAI, MSG_SELECT_BATTLECMD, MSG_SELECT_IDLECMD, MSG_SELECT_EFFECTYN, MSG_SELECT_YESNO,
  MSG_SELECT_CARD, MSG_SELECT_CHAIN, MSG_ANNOUNCE_NUMBER, K_CARD_PICK, K_CARD_FINISH, K_CARD_CANCEL,
  K_CHAIN_PASS, K_IDLE_SUMMON, K_IDLE_SPSUMMON, K_BATTLE_ATTACK, PHASE_MAIN1, LOCATION_MZONE, sid,
} from "./data.js";
import { SANCTUARY_HINT, SANCTUARY_ONE_HINT } from "../engine/players.js";
import { encode } from "./features.js";
import { Network, softmax } from "./model.js";
import { viewOf, cardTuple } from "./view.js";

export const KIND_NAMES = {
  0: "일반소환", 1: "소환", 2: "표시형식", 3: "세트", 4: "마함세트", 5: "효과발동",
  6: "배틀페이즈로", 7: "엔드페이즈로", 9: "효과발동", 10: "통상공격", 11: "메인2로",
  12: "엔드페이즈로", 13: "효과사용:예", 14: "효과사용:아니오", 15: "예", 16: "아니오",
  17: "옵션", 18: "카드선택", 19: "선택완료", 20: "취소", 21: "추가 발동", 22: "대응 안함",
  23: "숫자선언",
};

export const PHASE_NAMES = {
  0x01: "드로우", 0x02: "스탠바이", 0x04: "메인", 0x08: "배틀 개시", 0x10: "배틀 스텝",
  0x20: "데미지 스텝", 0x40: "데미지 계산", 0x80: "배틀 종료", 0x100: "메인2", 0x200: "엔드",
};

const ATTACK_HINT = 549;
const STANDBY_DOTTE_HINT = sid(10050111, 10);
const STANDBY_DOTTE_YESNO = sid(10050111, 0);
const HAND_LIMIT_HINT = sid(10050111, 2);
const VILLAGE_HINT = sid(10050111, 9);

/** Compact action key for replay odds header (e.g. sanctuary → "성전 선택"). */
export function actionKey(duel, d) {
  const hint = d?.hint ?? duel?.hints?.[d?.player] ?? 0;
  if (d?.type === "cards") {
    // 페이즈를 힌트보다 먼저: 드로우 힌트가 스탠바이에 남아 성전으로 오인되는 것 방지
    if (duel?.phase === 0x02) return "dotte";
    if (duel?.phase === 0x01) return "sanctuary";
    if (hint === STANDBY_DOTTE_HINT) return "dotte";
    if (hint === SANCTUARY_HINT || hint === SANCTUARY_ONE_HINT) return "sanctuary";
    if (hint === ATTACK_HINT) return "attack";
    if (hint === VILLAGE_HINT || hint === HAND_LIMIT_HINT) return "village";
    return "card";
  }
  if (d?.type === "chain") return "counter";
  if (d?.type === "battle") return "attack";
  if (d?.type === "idle") return "summon";
  if (d?.type === "yesno" && (d.desc === STANDBY_DOTTE_YESNO || hint === STANDBY_DOTTE_HINT)) return "dotte";
  if (d?.type === "yesno" || d?.type === "effectyn") return "yesno";
  if (d?.type === "number") return "number";
  const kinds = (d?.options || []).map((o) => o.kind);
  if (kinds.some((k) => k === K_BATTLE_ATTACK)) return "attack";
  if (kinds.some((k) => k === K_IDLE_SUMMON || k === K_IDLE_SPSUMMON)) return "summon";
  if (kinds.some((k) => k === K_CHAIN_PASS)) return "counter";
  return "other";
}

/** Where a card pick comes from, so the replay panel can keep only the listed cases. */
export function decisionSource(duel, d) {
  if (d?.type !== "cards") return "";
  const hint = d.hint ?? 0;
  if (hint === ATTACK_HINT) return "atk";
  if (hint === VILLAGE_HINT) return "fallen";       // 쓰러진 크리에메이트 → 성전석 마을
  if (hint === HAND_LIMIT_HINT) return "handLimit"; // 엔드 패 상한
  const link = duel?.building || duel?.solving;
  const code = link?.event?.code;
  const summon = duel?.C?.EVENT_SPSUMMON_SUCCESS;
  if (code && summon && code === summon) return "appear";
  const card = link?.card;
  if (!card) return "";
  const race = card.data?.race || 0;
  if (!(race & 7)) return "support";
  if (!code && card.location === LOCATION_MZONE) return "totte";
  return "";
}

/** Infer action key from a stored eval record (incl. older replays without `ak`). */
export function actionKeyFromRec(rec) {
  const chosen = String(rec?.o?.[rec.c] ?? "");
  const opts = Array.isArray(rec?.o) ? rec.o : [];
  const has = (re) => opts.some((o) => re.test(String(o || "")));
  // 스탠바이 카드선택: 옛 기록에 ak=sanctuary로 잘못 저장된 경우도 돗테로 보정
  if (rec.ph === "스탠바이" && (/^카드선택/.test(chosen) || has(/^카드선택/))) return "dotte";
  if (rec?.ak) return rec.ak;
  // Prefer the option that was actually taken (option list may mix attack + effect + end).
  if (/^체인|^추가 발동|^대응 안함/.test(chosen)) return "counter";
  if (/^통상공격|^메인2로/.test(chosen)) return "attack";
  if (/^소환\s|^일반소환|^배틀페이즈로/.test(chosen)) return "summon";
  if (/^효과발동|^세트|^마함세트|^엔드페이즈로/.test(chosen)) {
    if (rec.ph === "배틀 개시" || rec.ph === "배틀 스텝") return "attack";
    return "summon";
  }
  if (/^카드선택/.test(chosen)) {
    if (rec.ph === "드로우") return "sanctuary";
    if (rec.ph === "스탠바이") return "dotte";
    // Fallen creamate → pick sanctuary stones for village (VILLAGE_HINT)
    if (rec.ph === "데미지 계산" || rec.ph === "데미지 스텝") return "village";
    if (rec.ph === "엔드") return "village"; // hand-limit to village
    if (/배틀/.test(rec.ph || "")) return "attack";
    return "card";
  }
  if (/^(예|아니오|효과사용)/.test(chosen)) return "yesno";
  if (has(/^체인|^추가 발동|^대응 안함/)) return "counter";
  if (has(/^통상공격/) || has(/^메인2로/)) return "attack";
  if (has(/^소환\s/) || has(/^일반소환/) || has(/^배틀페이즈로/)) return "summon";
  if (rec.ph === "메인" || rec.ph === "메인2") {
    if (has(/효과발동|세트|엔드페이즈로/)) return "summon";
  }
  if (rec.ph === "배틀 개시" && has(/효과발동|엔드페이즈로/)) return "attack";
  if (rec.ph === "드로우" && has(/^카드선택/)) return "sanctuary";
  if (rec.ph === "스탠바이" && has(/^카드선택/)) return "dotte";
  if (has(/^카드선택/) && (rec.ph === "데미지 계산" || rec.ph === "데미지 스텝" || rec.ph === "엔드")) {
    return "village";
  }
  if (has(/^카드선택/) && /배틀/.test(rec.ph || "")) return "attack";
  if (has(/^카드선택/)) return "card";
  if (has(/^(예|아니오|효과사용)/)) return "yesno";
  return "other";
}

const MSG = {
  idle: MSG_SELECT_IDLECMD, battle: MSG_SELECT_BATTLECMD, chain: MSG_SELECT_CHAIN, cards: MSG_SELECT_CARD,
  yesno: MSG_SELECT_YESNO, effectyn: MSG_SELECT_EFFECTYN, number: MSG_ANNOUNCE_NUMBER,
};

let netCache = null;
let netUpdate = null;

async function getNet() {
  const { db, model } = await loadAI();
  if (!netCache || netUpdate !== model.update) {
    netCache = new Network(model);
    netUpdate = model.update;
  }
  return { db, model, net: netCache };
}

function cardCode(card) {
  if (!card) return 0;
  return Array.isArray(card) ? card[0] : (card.code || 0);
}

function cardSeq(card) {
  if (!card) return -1;
  return Array.isArray(card) ? Number(card[3]) : Number(card.sequence ?? -1);
}

function cardLoc(card) {
  if (!card) return -1;
  return Array.isArray(card) ? Number(card[2]) : Number(card.location ?? -1);
}

function cardCtrl(card, seat = 0) {
  if (!card) return seat;
  if (Array.isArray(card)) return Number(card[1]);
  return Number(card.controller ?? seat);
}

/** Battle lanes as the deciding seat sees them (seq 0/2/4 → 왼쪽/중앙/오른쪽). */
const BATTLE_SEQS = [0, 2, 4];
const BATTLE_PLACES = ["왼쪽", "중앙", "오른쪽"];

/** option label like logged_game.option_text; battle twins only: (왼쪽|중앙|오른쪽) */
export function optionText(db, o, duel = null, seat = 0) {
  let t = KIND_NAMES[o.kind] ?? String(o.kind);
  const code = cardCode(o.card);
  if (code) t += ` ${db.get(code)?.name || code}`;
  if (o.desc && (o.desc >= 1048576)) t += ` [${db.describe(o.desc)}]`;
  else if (o.kind === 23) t += ` ${o.desc}`;
  if (o.noop) t += " (변화 없음)";
  if (duel && o.card && cardLoc(o.card) === LOCATION_MZONE && BATTLE_SEQS.includes(cardSeq(o.card))) {
    const ctrl = cardCtrl(o.card, seat);
    const seq = cardSeq(o.card);
    const mzone = duel.p?.[ctrl]?.mzone || [];
    const twin = BATTLE_SEQS.some((s) => {
      const c = mzone[s];
      if (!c || cardCode(c) !== code) return false;
      if (!Array.isArray(o.card) && c === o.card) return false;
      return cardSeq(c) !== seq;
    });
    if (twin) {
      const i = BATTLE_SEQS.indexOf(seq);
      const place = BATTLE_PLACES[ctrl === seat ? i : 2 - i];
      t += ` (${place})`;
    }
  }
  return t;
}

function toAiOption(duel, o, seat) {
  return {
    kind: o.kind,
    card: o.card ? cardTuple(duel, o.card, seat) : null,
    desc: o.desc || 0,
    extra: 0,
    noop: !!o.noop,
  };
}

function pickOptions(cards, d, picked) {
  const out = [];
  cards.forEach((c, i) => {
    if (!picked.includes(i)) out.push({ kind: K_CARD_PICK, card: c, desc: 0, extra: 0, noop: false, value: i });
  });
  if (picked.length >= d.min && picked.length > 0) {
    out.push({ kind: K_CARD_FINISH, card: null, desc: 0, extra: 0, noop: false });
  }
  if (!picked.length && (d.cancelable || d.min === 0)) {
    out.push({ kind: K_CARD_CANCEL, card: null, desc: 0, extra: 0, noop: d.min > 0 });
  }
  return out;
}

function baseDecision(duel, d, seat) {
  return {
    msg: MSG[d.type] ?? MSG_SELECT_IDLECMD,
    player: seat,
    min: d.type === "cards" ? d.min : 0,
    max: d.type === "cards" ? d.max : 0,
    cancelable: !!d.cancelable,
    hint: duel.hints?.[seat] || 0,
    picked: null,
    context: null,
    options: d.type === "cards" ? [] : (d.options || []).map((o) => toAiOption(duel, o, seat)),
  };
}

function sameOpt(a, b) {
  if (!a || !b || a.kind !== b.kind || a.desc !== b.desc) return false;
  const ca = a.card, cb = b.card;
  if (!ca && !cb) return true;
  if (!ca || !cb) return false;
  return ca[0] === cb[0] && ca[1] === cb[1] && ca[2] === cb[2] && ca[3] === cb[3];
}

/** Score a decision; may filter sanctuary options (returns labels aligned to probs). */
function score(net, db, view, decision, engineChosen, labelFn) {
  if (!decision.options || decision.options.length < 2) return null;
  const before = decision.options.map((o) => ({ ...o, card: o.card ? [...o.card] : null }));
  decision.options = before.map((o) => ({ ...o, card: o.card ? [...o.card] : null }));
  const enc = encode(view, decision, db);
  if (!enc || !enc.opts || enc.opts.length < 2) return null;
  const { logits, value } = net.forward(enc);
  const probs = softmax(logits);
  const best = probs.reduce((a, p, i) => (p > probs[a] ? i : a), 0);
  const win = 50 * (Math.min(1, Math.max(-1, value)) + 1);
  let chosen = engineChosen;
  if (decision.options.length !== before.length || chosen < 0 || chosen >= before.length) {
    const want = before[Math.max(0, Math.min(engineChosen, before.length - 1))];
    chosen = decision.options.findIndex((o) => sameOpt(o, want));
    if (chosen < 0) chosen = best;
  } else if (decision.options !== before) {
    // same length; keep index
  }
  if (chosen >= probs.length) chosen = best;
  const options = decision.options.map((o, i) => labelFn(o, i));
  const codes = decision.options.map((o) => cardCode(o.card));
  return { probs, best, win, chosen, options, codes };
}

function isMainChainPass(duel, d, chosenKind) {
  return d.type === "chain" && duel.phase === PHASE_MAIN1 && chosenKind === K_CHAIN_PASS;
}

function pushRec(out, { turn, phase, p, chosen, best, win, options, probs, codes, frameIndex, ak, tp, src, mx }) {
  const pr = probs.map((x) => Math.round(100 * x));
  const rec = {
    t: turn,
    ph: phase,
    p,
    c: chosen,
    b: best,
    v: Math.round(win * 10) / 10,
    o: options,
    pr,
    cd: (codes || []).map((x) => Number(x) || 0),
  };
  if (ak) rec.ak = ak;
  if (frameIndex != null) rec.fi = frameIndex;
  if (tp === 0 || tp === 1) rec.tp = tp;
  if (src) rec.src = src;
  if (mx != null && Number.isFinite(mx)) rec.mx = mx;
  out.push(rec);
}

/**
 * Score one engine ask and append compact eval records.
 * @param {{ frameIndex?: number }} [meta]
 * @returns {Promise<{ update: number, recs: object[] }>}
 */
export async function scoreAsk(duel, d, answer, meta = {}) {
  const { db, model, net } = await getNet();
  const seat = d.player;
  const view = viewOf(duel, seat);
  const phase = PHASE_NAMES[duel.phase] || hexPhase(duel.phase);
  const turn = duel.turn || 0;
  const frameIndex = meta.frameIndex;
  const ak = actionKey(duel, d);
  const src = decisionSource(duel, d);
  const mx = d.type === "cards" ? Number(d.max) : null;
  const recs = [];
  const push = (scored) => {
    if (!scored) return;
    pushRec(recs, {
      turn, phase, p: seat, chosen: scored.chosen, best: scored.best, win: scored.win,
      options: scored.options, probs: scored.probs, codes: scored.codes, frameIndex, ak,
      tp: duel.turnPlayer, src, mx,
    });
  };

  if (d.type === "cards") {
    const cards = (d.cards || []).map((c) => cardTuple(duel, c, seat));
    const picked = [];
    const want = Array.isArray(answer) ? [...answer] : [];
    for (;;) {
      const decision = baseDecision(duel, d, seat);
      decision.picked = [...picked];
      decision.options = pickOptions(cards, d, picked);
      if (decision.options.length < 2) {
        if (want.length) {
          const next = want.shift();
          if (next != null) picked.push(next);
          else break;
          continue;
        }
        break;
      }
      let engineChosen;
      let applyPick = null;
      let done = false;
      if (want.length) {
        const next = want[0];
        const idx = decision.options.findIndex((o) => o.kind === K_CARD_PICK && o.value === next);
        if (idx >= 0) {
          engineChosen = idx;
          applyPick = next;
          want.shift();
        } else {
          const fin = decision.options.findIndex((o) => o.kind === K_CARD_FINISH);
          const can = decision.options.findIndex((o) => o.kind === K_CARD_CANCEL);
          engineChosen = answer == null && can >= 0 ? can : (fin >= 0 ? fin : 0);
          done = true;
        }
      } else {
        const fin = decision.options.findIndex((o) => o.kind === K_CARD_FINISH);
        const can = decision.options.findIndex((o) => o.kind === K_CARD_CANCEL);
        engineChosen = answer == null && can >= 0 ? can : (fin >= 0 ? fin : 0);
        done = true;
      }
      push(score(net, db, view, decision, engineChosen, (o) => optionText(db, o)));
      if (done) break;
      if (applyPick != null) picked.push(applyPick);
      if (picked.length >= Math.min(d.max || 99, cards.length)) break;
    }
    return { update: model.update, recs };
  }

  const decision = baseDecision(duel, d, seat);
  if (decision.options.length < 2) return { update: model.update, recs };
  const rawOpts = d.options || [];
  const chosen = typeof answer === "number" ? answer : 0;
  const chosenKind = rawOpts[chosen]?.kind;
  if (isMainChainPass(duel, d, chosenKind)) return { update: model.update, recs };

  push(score(net, db, view, decision, chosen, (o) => {
    // 동일 코드 트윈은 sequence까지 맞춰야 (왼쪽)/(중앙)/(오른쪽)이 갈림
    const raw = rawOpts.find((r) => r.kind === o.kind
      && cardCode(r.card) === cardCode(o.card)
      && (r.desc || 0) === (o.desc || 0)
      && cardLoc(r.card) === cardLoc(o.card)
      && cardSeq(r.card) === cardSeq(o.card));
    return optionText(db, raw || o, duel, seat);
  }));
  return { update: model.update, recs };
}

function hexPhase(p) {
  return `0x${Number(p || 0).toString(16)}`;
}
