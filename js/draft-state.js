/** Shared Arena (Draft) pick/ban state — no page side effects. */

export const BAN_COUNT = 2;
export const PICK_COUNT = 5;
/** 매 선택 후 해당 플레이어에게 더해 주는 시간(및 초기 시간) */
export const TURN_MS = 20000;
/** 밴픽 이후 덱 구성 제한 시간 */
export const DECKBUILD_MS = 180000;

/**
 * 선공=blue, 후공=red
 * 밴: 선1→후1→선1→후1
 * 픽: 선1→후2→선2→후2→선2→후1
 */
export const DRAFT_ORDER = [
  { side: "blue", type: "ban", count: 1 },
  { side: "red", type: "ban", count: 1 },
  { side: "blue", type: "ban", count: 1 },
  { side: "red", type: "ban", count: 1 },
  { side: "blue", type: "pick", count: 1 },
  { side: "red", type: "pick", count: 2 },
  { side: "blue", type: "pick", count: 2 },
  { side: "red", type: "pick", count: 2 },
  { side: "blue", type: "pick", count: 2 },
  { side: "red", type: "pick", count: 1 },
];

function emptySlots(n) {
  return Array.from({ length: n }, () => null);
}

export function createDraftState({ host, opp, vsAi = false, matchId = "" } = {}) {
  return {
    version: 2,
    matchId: matchId || `draft-${Date.now()}`,
    host: host || "",
    opp: opp || "",
    /** 동전 후 선공=blue, 후공=red */
    blue: host || "",
    red: opp || "",
    first: "",
    second: "",
    coinDone: false,
    coinSeed: 0,
    coinChooser: "",
    vsAi: !!vsAi,
    step: 0,
    bans: { blue: emptySlots(BAN_COUNT), red: emptySlots(BAN_COUNT) },
    picks: { blue: emptySlots(PICK_COUNT), red: emptySlots(PICK_COUNT) },
    timeLeft: { blue: TURN_MS, red: TURN_MS },
    pending: null,
    turnEndsAt: Date.now() + TURN_MS,
    done: false,
    /** 덱 구성 종료 시각 */
    deckbuildEndsAt: 0,
    /** 사이드별 덱 확정 */
    deckReady: { blue: false, red: false },
    /** 사이드별 확정 덱 { summoner, main, name } */
    decks: { blue: null, red: null },
    /** 양쪽 확정 후 대전 진입 플래그 */
    duelStarting: false,
  };
}

export function normalizeDraft(raw, fallback = {}) {
  const base = createDraftState(fallback);
  if (!raw || typeof raw !== "object") return base;
  const timeLeft = {
    blue: Math.max(0, Number(raw.timeLeft?.blue ?? base.timeLeft.blue) || TURN_MS),
    red: Math.max(0, Number(raw.timeLeft?.red ?? base.timeLeft.red) || TURN_MS),
  };
  return {
    ...base,
    ...raw,
    coinDone: !!raw.coinDone,
    coinSeed: Number(raw.coinSeed) || 0,
    coinChooser: String(raw.coinChooser || ""),
    first: String(raw.first || ""),
    second: String(raw.second || ""),
    // createDraftState가 매번 새 turnEndsAt을 넣으므로 raw 값을 명시적으로 유지
    turnEndsAt: raw.turnEndsAt != null ? Number(raw.turnEndsAt) : base.turnEndsAt,
    timeLeft,
    bans: {
      blue: [...(raw.bans?.blue || base.bans.blue)].slice(0, BAN_COUNT).concat(emptySlots(BAN_COUNT)).slice(0, BAN_COUNT),
      red: [...(raw.bans?.red || base.bans.red)].slice(0, BAN_COUNT).concat(emptySlots(BAN_COUNT)).slice(0, BAN_COUNT),
    },
    picks: {
      blue: [...(raw.picks?.blue || base.picks.blue)].slice(0, PICK_COUNT).concat(emptySlots(PICK_COUNT)).slice(0, PICK_COUNT),
      red: [...(raw.picks?.red || base.picks.red)].slice(0, PICK_COUNT).concat(emptySlots(PICK_COUNT)).slice(0, PICK_COUNT),
    },
    deckbuildEndsAt: raw.deckbuildEndsAt != null ? Number(raw.deckbuildEndsAt) : 0,
    deckReady: {
      blue: !!(raw.deckReady?.blue),
      red: !!(raw.deckReady?.red),
    },
    decks: {
      blue: raw.decks?.blue || null,
      red: raw.decks?.red || null,
    },
    duelStarting: !!raw.duelStarting,
  };
}

/** 선·후공 확정 후 blue/red·타이머 은행 세팅 */
export function applyCoinResult(draft, firstNick, secondNick) {
  const next = structuredClone(draft);
  next.first = firstNick;
  next.second = secondNick;
  next.blue = firstNick;
  next.red = secondNick;
  next.coinDone = true;
  next.step = 0;
  next.done = false;
  next.timeLeft = { blue: TURN_MS, red: TURN_MS };
  next.turnEndsAt = Date.now() + TURN_MS;
  return next;
}
