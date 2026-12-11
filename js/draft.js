import { toast } from "./ui.js";
import { loadSounds, playBgm, voice } from "./sound.js";
import {
  classCounts,
  handOrder,
  loadCards,
  setupTextSize,
  writeCardInfo,
} from "./decks.js?v=handOrder2";
import { deleteRoom, fetchRooms, upsertRoom } from "./lobby-rooms.js?v=hostSpectate1";
import { applyI18n, t } from "./ui-i18n.js?v=i18n58";
import { loadJson, mediaUrl } from "./local-assets.js";
import { setupSideSettings } from "./side-settings.js";
import { postPvpChat, watchPvpChat } from "./pvp.js";
import {
  applyCoinResult,
  createDraftState,
  DRAFT_ORDER,
  DECKBUILD_MS,
  TURN_MS,
  normalizeDraft,
} from "./draft-state.js?v=turn20";
import { saveMatch } from "./match-store.js";

const NICK_STORE = "kirafan.server.nick";
const ROOM_ID_STORE = "kirafan.room.id";

const me = (
  sessionStorage.getItem(NICK_STORE) ||
  localStorage.getItem(NICK_STORE) ||
  t("common.defaultNick")
).trim().slice(0, 20) || t("common.defaultNick");

const params = new URLSearchParams(location.search);
const demoMode = params.has("demo");
const roomId = demoMode ? "demo-draft" : (params.get("room") || sessionStorage.getItem(ROOM_ID_STORE) || "");

function arenaPlayLevel() {
  const fromUrl = Number(params.get("level"));
  if ([1, 2, 3, 4].includes(fromUrl)) return fromUrl;
  try {
    const saved = JSON.parse(localStorage.getItem("kirafan.aiMatch") || "{}");
    const n = Number(saved?.level);
    if ([1, 2, 3, 4].includes(n)) return n;
  } catch (_) { /* ignore */ }
  return 4;
}

/** @type {Map<number, any>} */
let cards = new Map();
/** @type {any[]} */
let battlePool = [];
/** 덱 구성용: 배틀+서포트 크리에메이트 */
/** @type {any[]} */
let creamatePool = [];
/** card id → ladder Elo (ban/pick AI step 1) */
/** @type {Map<number, number>} */
let eloById = new Map();
/** 밴픽 풀에서 제외: 슈가 · 비운의 인물? (토큰/특수) */
const BANPICK_EXCLUDE_IDS = new Set([10050011, 10053332]);
const BANPICK_EXCLUDE_NAME_RE = /슈가|비운의\s*인물/;
const SUPPORT_CLASSES = new Set(["승려", "알케미스트"]);
/** 래더와 동일: 드로우 코어 4~5종 고정 (미오, 코하루, 료코, 미라, 유리) */
const DRAW_CORE_IDS = [10054221, 10054212, 10055212, 10054311, 10054312];
const DRAW_CORE_SET = new Set(DRAW_CORE_IDS);
/** 래더와 동일: 나이트 최대 2종 (필드는 보통 1장만 서므로 손패 적체 방지) */
const MAX_KNIGHT_TYPES = 2;
/** 밴픽: Elo 높은 카드 우선 (낮을수록 날카로움). 아레나 AI는 상위권만 보고 샘플링 */
const ELO_BAN_TEMP = 7;
const ELO_PICK_TEMP = 9;
/** 점수에 가우시안 노이즈 → 같은 Elo여도 매판 다른 밴픽 */
const ELO_SCORE_NOISE = 22;
/** 아레나 AI 밴/픽 풀: 클래스별 상위 비율 (1=전체, 0.35≈상위 1/3) */
const AI_TOP_FRAC = 0.35;
/** 덱 채움: 클래스 Elo 하위 절반에서 최소 N종 확보 (고착 방지) */
const FILL_BOTTOM_SLOTS = 3;
const FILL_BOTTOM_TEMP = 40;
const FILL_TOP_TEMP = 35;
/** @type {any} */
let room = null;
/** @type {any} */
let draft = null;
/** @type {number[]} */
let selectedIds = [];
/** 밴픽 후 덱에 넣을 크리에메이트(고유 id). 픽은 잠금 */
/** @type {number[]} */
let deckCreamateIds = [];
/** @type {Set<number>} */
let lockedPickIds = new Set();
let deckbuildReady = false;
/** @type {number|null} */
let deckSummonerId = null;
let summonerPickerOpen = false;
let summonerPickerBound = false;
/** 선택 1종 = 3장, 메인 덱 상한 */
const DECKBUILD_COPIES = 3;
const DECKBUILD_MAIN_MAX = 60;
const DECKBUILD_SLOT_MAX = Math.floor(DECKBUILD_MAIN_MAX / DECKBUILD_COPIES); // 20
const SUMMONER_PICK_MAX = 6;
let applying = false;
let aiActing = false;
let coinBusy = false;
let timeoutBusy = false;
let resigning = false;
/** @type {{ roomId: string, nick: string, stop: (() => void)|null, rendered: number }|null} */
let chatSync = null;

function setPic(el, rel) {
  if (!el) return;
  mediaUrl(rel).then((url) => { el.src = url; }).catch(() => { el.src = rel; });
}

function currentAction() {
  if (!draft || draft.done || !draft.coinDone) return null;
  return DRAFT_ORDER[draft.step] || null;
}

function actionCount(act = currentAction()) {
  return Math.max(1, Number(act?.count) || 1);
}

function sideOfNick(nick) {
  if (!draft || !nick) return null;
  if (nick === draft.blue) return "blue";
  if (nick === draft.red) return "red";
  return null;
}

function mySide() {
  return sideOfNick(me);
}

function oppSide() {
  const mine = mySide();
  if (!mine) return null;
  return mine === "blue" ? "red" : "blue";
}

/** vsAi일 때 AI가 맡은 사이드(선공이면 blue, 후공이면 red) */
function aiSide() {
  if (!draft?.vsAi) return null;
  return sideOfNick(draft.opp);
}

function isMyDeckReady() {
  const side = mySide();
  return !!(side && draft?.deckReady?.[side]);
}

function isOppDeckReady() {
  if (draft?.vsAi) {
    const side = aiSide();
    return !!(side && draft?.deckReady?.[side]);
  }
  const side = oppSide();
  return !!(side && draft?.deckReady?.[side]);
}

function bothDecksReady() {
  return !!(draft?.deckReady?.blue && draft?.deckReady?.red);
}

function packArenaDeck(ids, summonerId, whoLabel) {
  const main = [];
  for (const id of ids) {
    const n = Number(id) || id;
    if (!cards.has(n)) continue;
    for (let i = 0; i < DECKBUILD_COPIES; i++) main.push(n);
  }
  return {
    name: t("draft.arenaDeckName", { who: whoLabel || me }),
    summoner: Number(summonerId) || summonerId,
    main,
  };
}

function isMyTurn() {
  const act = currentAction();
  const side = mySide();
  if (!act || !side || !draft?.coinDone) return false;
  return act.side === side;
}

/** 이 클라이언트가 타임아웃 시 대리 선택할 차례인지 */
function canAutoPick() {
  const act = currentAction();
  if (!act || !draft?.coinDone || draft.done || draft.resignedBy || resigning) return false;
  if (act.side === mySide()) return true;
  // vsAi: 로컬(호스트)이 AI 차례도 처리
  if (draft.vsAi && act.side === aiSide()) return true;
  return false;
}

function takenIds() {
  const set = new Set();
  if (!draft) return set;
  for (const side of ["blue", "red"]) {
    for (const id of draft.bans[side] || []) if (id != null) set.add(Number(id) || id);
    for (const id of draft.picks[side] || []) if (id != null) set.add(Number(id) || id);
  }
  return set;
}

function isTaken(id) {
  const taken = takenIds();
  const n = Number(id);
  return taken.has(id) || (n && taken.has(n));
}

function slotIndex(side, type) {
  const list = type === "ban" ? draft.bans[side] : draft.picks[side];
  return list.findIndex((v) => v == null);
}

/** 이번 액션에서 채워질 빈 슬롯 인덱스들 */
function activeSlotIndices(side, type, count) {
  const list = type === "ban" ? draft.bans[side] : draft.picks[side];
  const idxs = [];
  for (let i = 0; i < list.length && idxs.length < count; i++) {
    if (list[i] == null) idxs.push(i);
  }
  return idxs;
}

async function pushDraft(next) {
  if (!roomId || !room) return;
  draft = next;
  room = {
    ...room,
    match: {
      ...(room.match || {}),
      mode: "draft",
      roomId,
      host: draft.host,
      opp: draft.opp,
      vsAi: draft.vsAi,
      matchId: draft.matchId,
      draft,
    },
    status: "게임중",
    updatedAt: Date.now(),
  };
  if (demoMode) {
    renderAll();
    return;
  }
  applying = true;
  try {
    await upsertRoom(room);
  } finally {
    applying = false;
  }
  renderAll();
}

/**
 * 선택 확정 후 시간은행: 남은 시간 + TURN_MS(20초)를 해당 사이드에 저장하고
 * 다음 차례 사이드의 timeLeft로 turnEndsAt 설정
 * @param {number} [remainingMs] 타임아웃 시 0을 넘겨 남은 시간을 고정
 */
function finishTurnTimers(next, actedSide, remainingMs) {
  const now = Date.now();
  const remaining = remainingMs != null
    ? Math.max(0, remainingMs)
    : Math.max(0, Number(draft?.turnEndsAt || now) - now);
  if (!next.timeLeft) next.timeLeft = { blue: TURN_MS, red: TURN_MS };
  next.timeLeft[actedSide] = remaining + TURN_MS;
  if (next.step >= DRAFT_ORDER.length) {
    next.done = true;
    next.turnEndsAt = now;
    if (!next.deckbuildEndsAt) next.deckbuildEndsAt = now + DECKBUILD_MS;
    if (!next.deckReady) next.deckReady = { blue: false, red: false };
    if (!next.decks) next.decks = { blue: null, red: null };
    return;
  }
  const nextAct = DRAFT_ORDER[next.step];
  const bank = Math.max(0, Number(next.timeLeft[nextAct.side]) || TURN_MS);
  next.turnEndsAt = now + bank;
}

function applyIdsToAction(next, act, ids) {
  const list = act.type === "ban" ? next.bans[act.side] : next.picks[act.side];
  const idxs = [];
  for (let i = 0; i < list.length && idxs.length < ids.length; i++) {
    if (list[i] == null) idxs.push(i);
  }
  if (idxs.length < ids.length) return false;
  ids.forEach((id, j) => {
    list[idxs[j]] = id;
  });
  return true;
}

function renderSlots(kind) {
  for (const side of ["blue", "red"]) {
    const root = document.getElementById(`${kind}s-${side}`);
    const list = draft?.[kind === "ban" ? "bans" : "picks"]?.[side] || [];
    const act = currentAction();
    const count = actionCount(act);
    const activeIdxs = act && act.side === side && act.type === kind
      ? activeSlotIndices(side, kind, count)
      : [];
    const pending = (isMyTurn() && act?.side === side && act?.type === kind) ? selectedIds : [];
    root.replaceChildren(...list.map((id, i) => {
      const slot = document.createElement("div");
      slot.className = `draft-${kind}-slot`;
      const activePos = activeIdxs.indexOf(i);
      const previewId = id == null && activePos >= 0 ? pending[activePos] : null;
      const showId = id ?? previewId;
      if (id == null && !previewId) slot.classList.add("is-empty");
      if (activePos >= 0) slot.classList.add("is-active");
      if (previewId && id == null) slot.classList.add("is-pending");
      if (showId != null && cards.has(showId)) {
        const card = cards.get(showId);
        const img = document.createElement("img");
        img.alt = card.name;
        setPic(img, `pics/small/${showId}.jpg`);
        slot.append(img);
        slot.title = card.name;
        slot.style.cursor = "pointer";
        slot.addEventListener("pointerenter", () => showCardInfo(card));
        slot.addEventListener("click", () => showCardInfo(card));
      }
      return slot;
    }));
  }
}

function showCardInfo(card) {
  const preview = document.getElementById("preview");
  const info = document.getElementById("card-info");
  if (!card) {
    preview.removeAttribute("src");
    preview.alt = "";
    info.replaceChildren();
    return;
  }
  setPic(preview, `pics/${card.id}.jpg`);
  preview.alt = card.name;
  writeCardInfo(info, card);
}

const BATTLE_POOL_CLASSES = ["전사", "마법사", "나이트"];

/** 웹 밴픽 UI와 동일: 배틀 전사/마법/나이트만. 서포트·슈가·비운·토큰 제외 */
function isBanPickPoolCard(c) {
  if (!c || !c.battle) return false;
  if (c.kind === "token" || c.kind === "summoner") return false;
  if (!BATTLE_POOL_CLASSES.includes(c.class)) return false;
  if (SUPPORT_CLASSES.has(c.class)) return false;
  const id = Number(c.id) || c.id;
  if (BANPICK_EXCLUDE_IDS.has(id) || BANPICK_EXCLUDE_IDS.has(Number(id))) return false;
  if (BANPICK_EXCLUDE_NAME_RE.test(String(c.name || ""))) return false;
  return true;
}

/** 덱 구성용 크리에메이트(배틀+서포트). 슈가·비운·토큰·소환사 제외 */
function isDeckCreamateCard(c) {
  if (!c || c.kind !== "creamate") return false;
  if (c.kind === "token") return false;
  const id = Number(c.id) || c.id;
  if (BANPICK_EXCLUDE_IDS.has(id) || BANPICK_EXCLUDE_IDS.has(Number(id))) return false;
  if (BANPICK_EXCLUDE_NAME_RE.test(String(c.name || ""))) return false;
  return true;
}

function cardElo(id) {
  const n = Number(id) || id;
  return eloById.get(n) ?? eloById.get(Number(n)) ?? 1500;
}

async function loadDraftElo() {
  const map = new Map();
  const ingest = (data) => {
    const rows = Array.isArray(data?.rows) ? data.rows : [];
    for (const row of rows) {
      const code = Number(row.code) || row.code;
      const elo = Number(row.elo);
      if (code == null || !Number.isFinite(elo)) continue;
      map.set(code, elo);
    }
  };
  // Prefer draft ladder Elo for ban/pick; fall back to play card_ranking.
  try {
    ingest(await loadJson("data/draft_ranking.json"));
  } catch (_) { /* optional */ }
  if (!map.size) {
    try {
      ingest(await loadJson("data/card_ranking.json"));
    } catch (err) {
      console.warn("[draft] ranking load failed", err);
    }
  }
  eloById = map;
}

function makeChampButton(card, myTurn) {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "draft-champ";
  btn.dataset.id = String(card.id);
  if (selectedIds.some((x) => x === card.id || Number(x) === Number(card.id))) {
    btn.classList.add("is-selected");
  }
  if (isTaken(card.id)) btn.classList.add("is-taken");
  const img = document.createElement("img");
  img.alt = card.name;
  setPic(img, `pics/small/${card.id}.jpg`);
  btn.append(img);
  btn.title = card.name;
  btn.addEventListener("pointerenter", () => showCardInfo(card));
  btn.addEventListener("click", () => selectChamp(card.id, myTurn && !isTaken(card.id)));
  return btn;
}

function renderPool() {
  const list = [...battlePool].sort(handOrder);
  const root = document.getElementById("draft-pool");
  const myTurn = isMyTurn() && !draft?.done;
  root.classList.add("draft-pool--split");
  const cols = BATTLE_POOL_CLASSES.map((cls) => {
    const col = document.createElement("div");
    col.className = "draft-pool-col";
    col.dataset.class = cls;
    col.replaceChildren(
      ...list.filter((c) => c.class === cls).map((card) => makeChampButton(card, myTurn)),
    );
    return col;
  });
  root.replaceChildren(...cols);
}

function statusHintText() {
  if (!draft) return t("draft.pickHint");
  if (!draft.coinDone) return t("coin.headsPick");
  if (draft.done) return t("draft.phaseDone");
  const act = currentAction();
  if (!act) return t("draft.pickHint");
  const who = act.side === "blue" ? (draft.blue || t("draft.blue")) : (draft.red || t("draft.red"));
  const need = actionCount(act);
  return act.type === "ban"
    ? t("draft.pickHintBan", { who, n: need })
    : t("draft.pickHintPick", { who, n: need });
}

function renderSelected() {
  const name = document.getElementById("selected-name");
  const lock = document.getElementById("draft-lock");
  name.textContent = statusHintText();
  const need = actionCount();
  const ready = isMyTurn()
    && !draft?.done
    && draft?.coinDone
    && selectedIds.length === need
    && selectedIds.every((id) => !isTaken(id));
  lock.disabled = !ready;
  if (selectedIds.length) {
    const card = cards.get(selectedIds[selectedIds.length - 1]);
    if (card) showCardInfo(card);
  }
}

function sideSeconds(side) {
  if (!draft || draft.done || !draft.coinDone) return null;
  const act = currentAction();
  const bank = Math.max(0, Number(draft.timeLeft?.[side]) || 0);
  if (act && act.side === side) {
    return Math.max(0, Math.ceil((Number(draft.turnEndsAt) - Date.now()) / 1000));
  }
  return Math.max(0, Math.ceil(bank / 1000));
}

function renderTimer() {
  const left = document.getElementById("draft-timer-left");
  const right = document.getElementById("draft-timer-right");
  if (!left || !right) return;
  if (!draft || draft.done || !draft.coinDone) {
    left.textContent = "—";
    right.textContent = "—";
    left.classList.remove("is-urgent");
    right.classList.remove("is-urgent");
    return;
  }
  const blueSec = sideSeconds("blue");
  const redSec = sideSeconds("red");
  left.textContent = String(blueSec ?? "—");
  right.textContent = String(redSec ?? "—");
  const act = currentAction();
  left.classList.toggle("is-urgent", act?.side === "blue" && blueSec != null && blueSec <= 5);
  right.classList.toggle("is-urgent", act?.side === "red" && redSec != null && redSec <= 5);
}

function bannedIdSet() {
  const banned = new Set();
  if (!draft) return banned;
  for (const side of ["blue", "red"]) {
    for (const id of draft.bans?.[side] || []) {
      if (id != null) banned.add(Number(id) || id);
    }
  }
  return banned;
}

function sidePickIdList(side) {
  const out = [];
  if (!side || !draft) return out;
  const banned = bannedIdSet();
  for (const id of draft.picks?.[side] || []) {
    if (id == null) continue;
    const n = Number(id) || id;
    if (!banned.has(n) && cards.has(n)) out.push(n);
  }
  return out;
}

function myPickIdList() {
  return sidePickIdList(mySide());
}

function oppPickIdSet() {
  const set = new Set();
  const mine = mySide();
  if (!draft) return set;
  for (const side of ["blue", "red"]) {
    if (side === mine) continue;
    for (const id of sidePickIdList(side)) set.add(Number(id) || id);
  }
  return set;
}

/** 밴·상대 픽 등 덱에 넣을 수 없는 카드 */
function deckUnavailableIdSet() {
  const set = bannedIdSet();
  for (const id of oppPickIdSet()) set.add(Number(id) || id);
  return set;
}

/** 배틀+서포트 전체 풀(밴·상대픽 포함, 표시용) · 패순 */
function deckbuildCandidates() {
  if (!draft) return [];
  return [...creamatePool].sort(handOrder);
}

function summonerList() {
  return [...cards.values()]
    .filter((c) => c.kind === "summoner")
    .sort((a, b) => (a.id || 0) - (b.id || 0))
    .slice(0, SUMMONER_PICK_MAX);
}

function closeSummonerPicker() {
  summonerPickerOpen = false;
  const picker = document.getElementById("draft-summoner-picker");
  const slot = document.getElementById("draft-summoner-slot");
  if (picker) picker.hidden = true;
  if (slot) {
    slot.classList.remove("is-open");
    slot.setAttribute("aria-expanded", "false");
  }
}

function openSummonerPicker() {
  summonerPickerOpen = true;
  renderSummonerPicker();
  const picker = document.getElementById("draft-summoner-picker");
  const slot = document.getElementById("draft-summoner-slot");
  if (picker) picker.hidden = false;
  if (slot) {
    slot.classList.add("is-open");
    slot.setAttribute("aria-expanded", "true");
  }
}

function toggleSummonerPicker() {
  if (isMyDeckReady()) return;
  if (summonerPickerOpen) closeSummonerPicker();
  else openSummonerPicker();
}

function chooseDeckSummoner(id) {
  if (isMyDeckReady()) return;
  const n = Number(id) || id;
  if (!cards.has(n)) return;
  deckSummonerId = n;
  showCardInfo(cards.get(n));
  closeSummonerPicker();
  renderSummonerSlot();
}

function renderSummonerSlot() {
  const slot = document.getElementById("draft-summoner-slot");
  if (!slot) return;
  const card = deckSummonerId != null ? cards.get(deckSummonerId) : null;
  slot.replaceChildren();
  slot.classList.toggle("is-empty", !card);
  if (card) {
    const img = document.createElement("img");
    img.alt = card.name;
    setPic(img, `pics/small/${card.id}.jpg`);
    slot.append(img);
    slot.title = card.name;
  } else {
    slot.title = t("deck.summoner");
  }
  slot.classList.toggle("is-open", summonerPickerOpen);
  slot.setAttribute("aria-expanded", summonerPickerOpen ? "true" : "false");
}

function renderSummonerPicker() {
  const picker = document.getElementById("draft-summoner-picker");
  if (!picker) return;
  const list = summonerList();
  picker.replaceChildren(...list.map((card) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "draft-summoner-pick";
    if (deckSummonerId === card.id || Number(deckSummonerId) === Number(card.id)) {
      btn.classList.add("is-selected");
    }
    const img = document.createElement("img");
    img.alt = card.name;
    setPic(img, `pics/small/${card.id}.jpg`);
    btn.append(img);
    btn.title = card.name;
    btn.addEventListener("pointerenter", () => showCardInfo(card));
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      chooseDeckSummoner(card.id);
    });
    return btn;
  }));
  picker.hidden = !summonerPickerOpen;
}

function ensureDeckbuildState() {
  if (!draft?.done) {
    deckbuildReady = false;
    closeSummonerPicker();
    return;
  }
  if (!draft.deckbuildEndsAt) {
    draft.deckbuildEndsAt = Date.now() + DECKBUILD_MS;
  }
  if (!draft.deckReady) draft.deckReady = { blue: false, red: false };
  if (!draft.decks) draft.decks = { blue: null, red: null };
  if (deckbuildReady) return;
  const picks = myPickIdList();
  lockedPickIds = new Set(picks);
  deckCreamateIds = [...picks];
  // 원격에 내 확정 덱이 있으면 복원
  const side = mySide();
  const saved = side && draft.decks?.[side];
  if (saved?.main?.length) {
    const uniq = [];
    const seen = new Set();
    for (const id of saved.main) {
      const n = Number(id) || id;
      if (seen.has(n)) continue;
      seen.add(n);
      uniq.push(n);
    }
    if (uniq.length) deckCreamateIds = uniq.slice(0, DECKBUILD_SLOT_MAX);
    if (saved.summoner != null) deckSummonerId = Number(saved.summoner) || saved.summoner;
  }
  if (deckSummonerId == null) {
    const first = summonerList()[0];
    if (first) deckSummonerId = first.id;
  }
  deckbuildReady = true;
}

/** 선택 크리에메이트 ×3 장으로 구성 비율 */
function arenaMainIds() {
  const main = [];
  for (const id of deckCreamateIds) {
    const n = Number(id) || id;
    if (!cards.has(n)) continue;
    for (let i = 0; i < DECKBUILD_COPIES; i++) main.push(n);
  }
  return main;
}

function renderDeckRatio() {
  const countEl = document.getElementById("draft-main-count");
  const classEl = document.getElementById("draft-class-counts");
  if (!countEl || !classEl) return;
  const main = arenaMainIds();
  countEl.textContent = String(main.length);
  classEl.textContent = classCounts(cards, { main });
}

function isDeckSelected(id) {
  const n = Number(id) || id;
  return deckCreamateIds.some((x) => x === n || Number(x) === Number(n));
}

function toggleDeckCreamate(id) {
  const n = Number(id) || id;
  if (!cards.has(n)) return;
  if (isMyDeckReady()) {
    showCardInfo(cards.get(n));
    return;
  }
  if (lockedPickIds.has(n) || lockedPickIds.has(Number(n))) {
    showCardInfo(cards.get(n));
    return;
  }
  const blocked = deckUnavailableIdSet();
  if (blocked.has(n) || blocked.has(Number(n))) {
    showCardInfo(cards.get(n));
    return;
  }
  if (isDeckSelected(n)) {
    deckCreamateIds = deckCreamateIds.filter((x) => x !== n && Number(x) !== Number(n));
  } else {
    if (deckCreamateIds.length >= DECKBUILD_SLOT_MAX
      || arenaMainIds().length + DECKBUILD_COPIES > DECKBUILD_MAIN_MAX) {
      toast(t("deck.mainFull", { n: DECKBUILD_MAIN_MAX }));
      showCardInfo(cards.get(n));
      return;
    }
    deckCreamateIds = [...deckCreamateIds, n];
  }
  renderDeckbuild();
}

function makeDeckCardButton(card, { picked = false, inDeck = false, unavailable = false, onClick } = {}) {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "draft-deckbuild-card";
  btn.dataset.id = String(card.id);
  if (picked) btn.classList.add("is-picked");
  else if (inDeck) btn.classList.add("is-in-deck");
  if (unavailable) btn.classList.add("is-unavailable");
  const img = document.createElement("img");
  img.alt = card.name;
  setPic(img, `pics/small/${card.id}.jpg`);
  btn.append(img);
  btn.title = card.name;
  btn.addEventListener("pointerenter", () => showCardInfo(card));
  btn.addEventListener("click", () => {
    showCardInfo(card);
    if (onClick) onClick(card.id);
  });
  return btn;
}

function renderDeckbuild() {
  const center = document.querySelector(".draft-center");
  const edit = document.getElementById("draft-deckedit");
  const selectedGrid = document.getElementById("draft-selected-grid");
  const poolGrid = document.getElementById("draft-deckbuild-grid");
  const done = !!draft?.done;
  if (center) center.classList.toggle("is-deckedit", done);
  if (edit) edit.hidden = !done;
  if (!done) {
    if (selectedGrid) selectedGrid.replaceChildren();
    if (poolGrid) poolGrid.replaceChildren();
    closeSummonerPicker();
    renderSummonerSlot();
    renderDeckRatio();
    const lockOff = document.getElementById("draft-deckbuild-lock");
    if (lockOff) lockOff.disabled = true;
    return;
  }
  ensureDeckbuildState();
  renderSummonerSlot();
  if (summonerPickerOpen) renderSummonerPicker();

  const pickSet = lockedPickIds;
  if (selectedGrid) {
    const selectedCards = deckCreamateIds
      .map((id) => cards.get(Number(id) || id))
      .filter(Boolean)
      .sort(handOrder);
    const slots = [];
    for (let i = 0; i < DECKBUILD_SLOT_MAX; i++) {
      const card = selectedCards[i];
      if (card) {
        slots.push(makeDeckCardButton(card, {
          picked: pickSet.has(card.id) || pickSet.has(Number(card.id)),
          inDeck: true,
          onClick: (id) => toggleDeckCreamate(id),
        }));
      } else {
        const empty = document.createElement("div");
        empty.className = "draft-deckbuild-card is-empty";
        empty.setAttribute("aria-hidden", "true");
        slots.push(empty);
      }
    }
    selectedGrid.replaceChildren(...slots);
  }

  if (poolGrid) {
    const list = deckbuildCandidates();
    const blocked = deckUnavailableIdSet();
    const makeBtn = (card) => {
      const id = card.id;
      const n = Number(id) || id;
      const mine = pickSet.has(id) || pickSet.has(n);
      const blockedHere = blocked.has(id) || blocked.has(n);
      return makeDeckCardButton(card, {
        picked: mine,
        inDeck: isDeckSelected(id),
        unavailable: blockedHere && !mine,
        onClick: (cid) => toggleDeckCreamate(cid),
      });
    };
    // 배틀 3분할(전사|마법사|나이트) + 서포트(승려|알케미스트)
    const colClasses = [...BATTLE_POOL_CLASSES, "승려", "알케미스트"];
    poolGrid.classList.add("draft-pool--split");
    poolGrid.replaceChildren(...colClasses.map((cls) => {
      const col = document.createElement("div");
      col.className = "draft-pool-col";
      col.dataset.class = cls;
      col.replaceChildren(...list.filter((c) => c.class === cls).map(makeBtn));
      return col;
    }));
  }
  renderDeckRatio();
  renderDeckStatus();
  const lockBtn = document.getElementById("draft-deckbuild-lock");
  if (lockBtn) {
    const ready = isMyDeckReady();
    lockBtn.disabled = !ready && deckCreamateIds.length < DECKBUILD_SLOT_MAX;
    lockBtn.textContent = ready ? t("draft.deckbuildCancel") : t("draft.lock");
    lockBtn.classList.toggle("is-ready", ready);
  }
  if (bothDecksReady() && !enteringDuel) {
    startArenaDuel().catch((err) => console.error(err));
  }
}

function deckbuildSecondsLeft() {
  if (!draft?.done) return null;
  const ends = Number(draft.deckbuildEndsAt) || 0;
  if (!ends) return Math.floor(DECKBUILD_MS / 1000);
  return Math.max(0, Math.ceil((ends - Date.now()) / 1000));
}

function makeStatusThumb(id) {
  const el = document.createElement("div");
  el.className = "draft-deck-status-card";
  const n = id == null ? null : (Number(id) || id);
  const card = n != null ? cards.get(n) : null;
  if (!card) {
    el.classList.add("is-empty");
    el.setAttribute("aria-hidden", "true");
    return el;
  }
  const img = document.createElement("img");
  img.alt = card.name;
  setPic(img, `pics/small/${card.id}.jpg`);
  el.append(img);
  el.title = card.name;
  el.addEventListener("pointerenter", () => showCardInfo(card));
  return el;
}

function renderDeckStatusCards() {
  const bansRoot = document.getElementById("draft-deck-status-bans");
  const picksRoot = document.getElementById("draft-deck-status-picks");
  if (!bansRoot || !picksRoot) return;
  const opp = draft?.vsAi ? aiSide() : oppSide();
  if (!draft?.done || !opp) {
    bansRoot.replaceChildren();
    picksRoot.replaceChildren();
    return;
  }
  // 밴: 양측 합쳐 4장 (내 밴 → 상대 밴)
  const mine = mySide();
  const bans = [
    ...(draft.bans?.[mine] || []),
    ...(draft.bans?.[opp] || []),
  ];
  const picks = draft.picks?.[opp] || [];
  bansRoot.replaceChildren(...bans.map((id) => makeStatusThumb(id)));
  picksRoot.replaceChildren(...picks.map((id) => makeStatusThumb(id)));
}

function renderDeckStatus() {
  const mainEl = document.getElementById("draft-deck-status-main");
  const oppEl = document.getElementById("draft-deck-status-opp");
  if (!mainEl || !oppEl) return;
  if (!draft?.done) {
    mainEl.textContent = "—";
    oppEl.textContent = "—";
    renderDeckStatusCards();
    return;
  }
  const sec = deckbuildSecondsLeft() ?? Math.floor(DECKBUILD_MS / 1000);
  mainEl.innerHTML = t("draft.deckbuildPlease", { sec });
  oppEl.textContent = isOppDeckReady()
    ? t("draft.deckbuildOppReady")
    : t("draft.deckbuildOppBuilding");
  renderDeckStatusCards();
}

function buildAiArenaDeck() {
  const side = aiSide();
  if (!side || !draft) return null;
  const banned = bannedIdSet();
  const oppSide = side === "blue" ? "red" : "blue";
  const oppPicks = new Set(
    (draft.picks?.[oppSide] || []).map((id) => Number(id) || id).filter((id) => id != null),
  );
  const picks = (draft.picks?.[side] || [])
    .filter((id) => id != null)
    .map((id) => Number(id) || id)
    .filter((id) => cards.has(id) && !banned.has(id));
  const ids = [...picks];
  const used = new Set(ids.map((id) => Number(id) || id));
  // 래더와 동일: 드로우 코어 4 또는 5종 고정 (밴·이미 쓴 카드 제외)
  const coreAvail = DRAW_CORE_IDS.filter((id) => {
    const n = Number(id) || id;
    return cards.has(n) && !banned.has(n) && !used.has(n) && !oppPicks.has(n);
  });
  if (coreAvail.length) {
    const want = Math.min(Math.random() < 0.5 ? 4 : 5, coreAvail.length);
    const shuffled = [...coreAvail].sort(() => Math.random() - 0.5);
    for (const id of shuffled.slice(0, want)) {
      ids.push(id);
      used.add(Number(id) || id);
    }
  }
  // 채움: 하위 Elo 최소 FILL_BOTTOM_SLOTS종 확보 후, 나머진 Elo 가중 (나이트 ≤2종).
  const isKnightId = (id) => cards.get(Number(id) || id)?.class === "나이트";
  const knightCount = () => ids.filter((id) => isKnightId(id)).length;
  const scored = creamatePool
    .map((c) => c.id)
    .filter((id) => {
      const n = Number(id) || id;
      return !banned.has(n) && !used.has(n) && !oppPicks.has(n) && !DRAW_CORE_SET.has(n);
    })
    .map((id) => ({ id, score: cardElo(id) }))
    .sort((a, b) => b.score - a.score || Number(a.id) - Number(b.id));
  const pool = scored.map((x) => ({ ...x }));
  const bottomSet = new Set(splitHalfIds(pool.map((x) => x.id)).bottom.map((id) => Number(id) || id));
  const takeOne = (fromBottom) => {
    const kn = knightCount();
    let avail = pool.filter((x) => !isKnightId(x.id) || kn < MAX_KNIGHT_TYPES);
    if (fromBottom) {
      avail = avail.filter((x) => bottomSet.has(Number(x.id) || x.id));
    }
    if (!avail.length) return false;
    const pick = pickTopWeighted(avail, 1, fromBottom ? FILL_BOTTOM_TEMP : FILL_TOP_TEMP);
    if (!pick.length) return false;
    const id = pick[0];
    ids.push(id);
    used.add(Number(id) || id);
    const ix = pool.findIndex((x) => (Number(x.id) || x.id) === (Number(id) || id));
    if (ix >= 0) pool.splice(ix, 1);
    return true;
  };
  const bottomNeed = Math.min(FILL_BOTTOM_SLOTS, Math.max(0, DECKBUILD_SLOT_MAX - ids.length));
  for (let i = 0; i < bottomNeed; i++) {
    if (ids.length >= DECKBUILD_SLOT_MAX) break;
    if (!takeOne(true)) break;
  }
  while (ids.length < DECKBUILD_SLOT_MAX && pool.length) {
    if (!takeOne(false)) break;
  }
  const list = summonerList();
  const summoner = list.length
    ? list[Math.floor(Math.random() * list.length)].id
    : deckSummonerId;
  if (summoner == null || ids.length < DECKBUILD_SLOT_MAX) return null;
  return packArenaDeck(ids, summoner, draft.opp || t("draft.aiOpp"));
}

let enteringDuel = false;

async function toggleDeckReady() {
  if (!draft?.done || resigning || enteringDuel) return;
  const side = mySide();
  if (!side) return;
  if (isMyDeckReady()) {
    const next = structuredClone(draft);
    if (!next.deckReady) next.deckReady = { blue: false, red: false };
    if (!next.decks) next.decks = { blue: null, red: null };
    next.deckReady[side] = false;
    next.decks[side] = null;
    await pushDraft(next);
    return;
  }
  if (deckCreamateIds.length < DECKBUILD_SLOT_MAX) {
    toast(t("draft.needDeckFull", { n: DECKBUILD_SLOT_MAX }));
    return;
  }
  if (deckSummonerId == null) {
    toast(t("deck.noSummoner"));
    return;
  }
  const pack = packArenaDeck(
    deckCreamateIds,
    deckSummonerId,
    draft[side] || me,
  );
  const next = structuredClone(draft);
  if (!next.deckReady) next.deckReady = { blue: false, red: false };
  if (!next.decks) next.decks = { blue: null, red: null };
  if (!next.deckbuildEndsAt) next.deckbuildEndsAt = Date.now() + DECKBUILD_MS;
  next.deckReady[side] = true;
  next.decks[side] = pack;

  if (draft.vsAi) {
    const ai = aiSide();
    if (ai && !next.deckReady[ai]) {
      const aiPack = buildAiArenaDeck();
      if (!aiPack) {
        toast(t("draft.deckbuildAiFail"));
        return;
      }
      next.deckReady[ai] = true;
      next.decks[ai] = aiPack;
    }
  }
  await pushDraft(next);
  if (next.deckReady.blue && next.deckReady.red) {
    await startArenaDuel();
  }
}

async function startArenaDuel() {
  if (enteringDuel || !draft || !bothDecksReady()) return;
  enteringDuel = true;
  const bluePack = draft.decks?.blue;
  const redPack = draft.decks?.red;
  if (!bluePack?.summoner || !redPack?.summoner) {
    enteringDuel = false;
    toast(t("draft.deckbuildStartFail"));
    return;
  }
  const hostNick = draft.host || draft.blue;
  const oppNick = draft.opp || draft.red;
  const hostSide = sideOfNick(hostNick) || "blue";
  const oppSideName = hostSide === "blue" ? "red" : "blue";
  const hostPack = draft.decks[hostSide];
  const oppPack = draft.decks[oppSideName];
  const playLevel = draft.vsAi ? arenaPlayLevel() : 4;
  const firstNick = String(draft.first || hostNick || "").trim();
  const matchPayload = {
    pvp: !draft.vsAi,
    vsAi: !!draft.vsAi,
    arena: true,
    first: firstNick,
    hostFirst: firstNick === String(hostNick || "").trim(),
    roomId,
    matchId: draft.matchId || "",
    host: hostNick,
    opp: oppNick,
    localNick: me,
    level: playLevel,
    bot: draft.vsAi ? (oppNick || "") : "",
    players: {
      [hostNick]: hostPack,
      [oppNick]: oppPack,
    },
    me: sideOfNick(me) === hostSide ? hostPack : oppPack,
    ai: sideOfNick(me) === hostSide ? oppPack : hostPack,
  };
  try {
    if (!demoMode && room) {
      const next = structuredClone(draft);
      next.duelStarting = true;
      room = {
        ...room,
        match: {
          ...(room.match || {}),
          mode: "draft",
          arena: true,
          first: matchPayload.first,
          hostFirst: matchPayload.hostFirst,
          roomId,
          host: hostNick,
          opp: oppNick,
          vsAi: !!draft.vsAi,
          pvp: !draft.vsAi,
          matchId: draft.matchId,
          draft: next,
          players: matchPayload.players,
          level: playLevel,
          bot: matchPayload.bot,
        },
        status: "게임중",
        updatedAt: Date.now(),
      };
      await upsertRoom(room);
    }
  } catch (err) {
    console.warn("arena duel room sync failed", err);
  }
  saveMatch(matchPayload, me);
  stopChatSync();
  const q = new URLSearchParams({
    pvp: "1",
    room: String(roomId || "demo-draft"),
    nick: me,
  });
  location.href = `game.html?${q}`;
}

function setupDeckeditControls() {
  document.getElementById("draft-exit")?.addEventListener("click", () => {
    resignAndLeave().catch((err) => console.error(err));
  });
  document.getElementById("draft-deckbuild-lock")?.addEventListener("click", () => {
    toggleDeckReady().catch((err) => {
      console.error(err);
      toast(t("draft.lockFail"));
    });
  });

  const slot = document.getElementById("draft-summoner-slot");
  slot?.addEventListener("click", (e) => {
    e.stopPropagation();
    if (!draft?.done) return;
    if (deckSummonerId != null && cards.has(deckSummonerId)) {
      showCardInfo(cards.get(deckSummonerId));
    }
    toggleSummonerPicker();
  });

  if (!summonerPickerBound) {
    summonerPickerBound = true;
    document.addEventListener("click", (e) => {
      if (!summonerPickerOpen) return;
      const wrap = document.getElementById("draft-summoner-wrap");
      if (wrap && wrap.contains(e.target)) return;
      closeSummonerPicker();
    });
  }
}

/** 밴픽을 랜덤으로 전부 채우고 덱 구성 화면으로 전환 */
async function skipBanPickToDeckbuild() {
  if (!draft || !battlePool.length) return;
  hideCoinUi();
  const first = draft.host || me;
  const second = draft.opp || t("draft.aiOpp");
  let next = applyCoinResult(draft, first, second);
  const used = new Set();
  const take = (n) => {
    const pool = battlePool.map((c) => c.id).filter((id) => !used.has(id));
    const out = [];
    const copy = [...pool];
    while (out.length < n && copy.length) {
      const i = Math.floor(Math.random() * copy.length);
      const id = copy.splice(i, 1)[0];
      used.add(id);
      out.push(id);
    }
    return out;
  };
  next.step = 0;
  for (const act of DRAFT_ORDER) {
    const ids = take(Math.max(1, Number(act.count) || 1));
    if (!applyIdsToAction(next, act, ids)) break;
    next.step += 1;
  }
  next.step = DRAFT_ORDER.length;
  next.done = true;
  next.pending = null;
  next.turnEndsAt = Date.now();
  next.deckbuildEndsAt = Date.now() + DECKBUILD_MS;
  next.deckReady = { blue: false, red: false };
  next.decks = { blue: null, red: null };
  deckbuildReady = false;
  selectedIds = [];
  await pushDraft(next);
}

function renderAll() {
  const coinEl = document.getElementById("draft-coin");
  // 빈 오버레이를 미리 열지 않음 — showCoinUi가 이미지·버튼과 함께 연다
  if (coinEl && (draft?.coinDone || !coinBusy)) coinEl.hidden = true;
  if (coinEl && coinBusy && !draft?.coinDone) coinEl.hidden = false;
  document.getElementById("tray-name-blue").textContent = draft?.blue || "—";
  document.getElementById("tray-name-red").textContent = draft?.red || "—";
  renderSlots("ban");
  renderSlots("pick");
  renderPool();
  renderSelected();
  renderTimer();
  renderDeckbuild();
  const doneEl = document.getElementById("draft-done");
  if (doneEl) doneEl.hidden = true;
}

function selectChamp(id, canSelect = true) {
  const card = cards.get(id);
  if (!card) return;
  showCardInfo(card);
  if (!canSelect || draft?.done || !draft?.coinDone) {
    renderSelected();
    return;
  }
  if (isTaken(id)) return;
  const need = actionCount();
  const idx = selectedIds.findIndex((x) => x === id || Number(x) === Number(id));
  if (idx >= 0) {
    selectedIds = selectedIds.filter((_, i) => i !== idx);
  } else if (selectedIds.length < need) {
    selectedIds = [...selectedIds, id];
  } else if (need === 1) {
    selectedIds = [id];
  } else {
    // 이미 need장 선택됨 → 맨 앞 교체
    selectedIds = [...selectedIds.slice(1), id];
  }
  renderSelected();
  renderPool();
  renderSlots(currentAction()?.type || "pick");
}

function normalizeIdList(ids, need) {
  const unique = [];
  for (const id of ids || []) {
    const n = Number(id);
    const use = Number.isFinite(n) && n !== 0 ? n : id;
    if (use == null || use === "" || isTaken(use)) continue;
    if (unique.includes(use)) continue;
    unique.push(use);
    if (need != null && unique.length >= need) break;
  }
  return unique;
}

/**
 * 현재 액션에 ids를 확정. force면 내 차례 검사를 건너뜀(타임아웃/AI용).
 * @returns {Promise<boolean>}
 */
async function commitAction(ids, { force = false, remainingMs = null, quiet = false } = {}) {
  if (!draft || draft.done || !draft.coinDone) return false;
  const act = currentAction();
  if (!act) return false;
  if (!force && !isMyTurn()) return false;
  const need = actionCount(act);
  const unique = normalizeIdList(ids, need);
  if (unique.length !== need) {
    if (!quiet) toast(need > 1 ? t("draft.needMulti", { n: need }) : t("draft.needPick"));
    return false;
  }
  const next = structuredClone(draft);
  if (!applyIdsToAction(next, act, unique)) return false;
  next.pending = null;
  next.step += 1;
  finishTurnTimers(next, act.side, remainingMs);
  selectedIds = [];
  // 밴 → destroy(defeat), 픽 → summon (복수 선택 시 첫 번째만)
  const cue = act.type === "ban" ? "defeat" : act.type === "pick" ? "summon" : null;
  if (cue && unique[0] != null) {
    voice(cue, Number(unique[0]) || unique[0]);
  }
  await pushDraft(next);
  if (!next.done) maybeAiTurn();
  return true;
}

async function lockIn(ids = selectedIds) {
  await commitAction(ids, { force: false });
}

function availableIds() {
  return battlePool.map((c) => c.id).filter((id) => !isTaken(id));
}

function pickRandomIds(n, avoid = []) {
  const avoidSet = new Set(avoid.map((id) => Number(id) || id));
  const pool = availableIds().filter((id) => !avoidSet.has(id) && !avoidSet.has(Number(id)));
  const out = [];
  const copy = [...pool];
  while (out.length < n && copy.length) {
    const i = Math.floor(Math.random() * copy.length);
    out.push(copy.splice(i, 1)[0]);
  }
  return out;
}

/** Softmax-ish sample from scored candidates (higher score → more likely). */
function pickTopWeighted(scored, n, temperature = 28) {
  const out = [];
  const pool = scored.map((x) => ({ ...x }));
  const T = Math.max(8, temperature);
  while (out.length < n && pool.length) {
    const max = Math.max(...pool.map((x) => x.score));
    const weights = pool.map((x) => Math.exp((x.score - max) / T));
    const sum = weights.reduce((a, b) => a + b, 0) || 1;
    let r = Math.random() * sum;
    let idx = pool.length - 1;
    for (let i = 0; i < pool.length; i++) {
      r -= weights[i];
      if (r <= 0) {
        idx = i;
        break;
      }
    }
    out.push(pool[idx].id);
    pool.splice(idx, 1);
  }
  return out;
}

/**
 * Step-1 ban/pick AI (web-aligned pool only):
 * - ban: deny high-Elo cards the opponent could take
 * - pick: take high-Elo, light class diversity vs own picks
 */
/** 클래스별 Elo 상위/하위 절반 */
function splitHalfIds(ids) {
  return splitFracIds(ids, 0.5);
}

/** 클래스별 Elo 상위 `frac` (아레나 AI용) */
function splitFracIds(ids, frac = 0.5) {
  const byClass = new Map();
  for (const id of ids) {
    const c = cards.get(Number(id) || id);
    if (!c) continue;
    const cls = c.class || "?";
    if (!byClass.has(cls)) byClass.set(cls, []);
    byClass.get(cls).push(id);
  }
  const top = [];
  const bottom = [];
  const keepFrac = Math.min(1, Math.max(0.05, frac));
  for (const group of byClass.values()) {
    const uniq = [...new Set(group.map((id) => Number(id) || id))]
      .sort((a, b) => cardElo(b) - cardElo(a) || Number(a) - Number(b));
    const nKeep = Math.max(1, Math.ceil(uniq.length * keepFrac));
    top.push(...uniq.slice(0, nKeep));
    bottom.push(...uniq.slice(nKeep));
  }
  return { top, bottom };
}

function topHalfIds(ids) {
  return splitHalfIds(ids).top;
}

function gaussNoise() {
  // Box-Muller
  let u = 0;
  let v = 0;
  while (u === 0) u = Math.random();
  while (v === 0) v = Math.random();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

function pickAiIds(n, type = "pick") {
  const side = aiSide();
  const myPicks = (draft?.picks?.[side] || []).map((id) => Number(id) || id);
  const classCount = (cls) => myPicks.filter((id) => cards.get(Number(id) || id)?.class === cls).length;
  const knightN = classCount("나이트");
  let pool = availableIds();
  // Stronger pool: class top ~35%, else fall back to top half
  const elite = splitFracIds(pool, AI_TOP_FRAC).top;
  if (elite.length >= Math.max(n, 4)) pool = elite;
  else {
    const half = topHalfIds(pool);
    if (half.length) pool = half;
  }
  const scored = pool.map((id) => {
    let score = cardElo(id) + gaussNoise() * ELO_SCORE_NOISE;
    if (type === "pick") {
      const cls = cards.get(Number(id) || id)?.class;
      if (cls) {
        if (cls === "나이트" && knightN >= MAX_KNIGHT_TYPES) score -= 200;
        const nSame = classCount(cls);
        if (nSame >= 2) score -= 40;
        if (nSame >= 3) score -= 70;
      }
    }
    return { id, score };
  });
  scored.sort((a, b) => b.score - a.score || Number(a.id) - Number(b.id));
  // Softmax: high Elo preferred, but never argmax-only → variable ban/pick lines
  return pickTopWeighted(scored, n, type === "ban" ? ELO_BAN_TEMP : ELO_PICK_TEMP);
}

/** 상대 AI: Elo 휴리스틱 밴/픽 (웹 밴픽 풀만, 서포트·슈가·비운 제외) */
async function maybeAiTurn() {
  if (aiActing || !draft || draft.done || !draft.vsAi || !draft.coinDone) return;
  const side = aiSide();
  const act = currentAction();
  if (!side || !act || act.side !== side) return;
  if (!availableIds().length) return;

  aiActing = true;
  try {
    await new Promise((r) => setTimeout(r, 400 + Math.floor(Math.random() * 500)));
    while (draft && !draft.done && draft.vsAi && draft.coinDone) {
      const still = currentAction();
      if (!still || still.side !== side) break;
      const need = actionCount(still);
      const ids = pickAiIds(need, still.type === "ban" ? "ban" : "pick");
      if (ids.length < need) break;
      const ok = await commitAction(ids, { force: true, quiet: true });
      if (!ok || draft.done) break;
      const follow = currentAction();
      if (!follow || follow.side !== side) break;
      await new Promise((r) => setTimeout(r, 350 + Math.floor(Math.random() * 350)));
    }
  } finally {
    aiActing = false;
  }
}

async function onTimeout() {
  if (!draft || draft.done || !draft.coinDone || timeoutBusy || aiActing) return;
  const act = currentAction();
  if (!act || !canAutoPick()) return;

  timeoutBusy = true;
  // 재진입 방지(남은 시간은 0으로 확정에 반영)
  const endsAt = Number(draft.turnEndsAt) || Date.now();
  draft.turnEndsAt = Date.now() + 86400000;
  try {
    // AI 차례면 AI 로직에 맡김
    if (draft.vsAi && act.side === aiSide() && act.side !== mySide()) {
      await maybeAiTurn();
      return;
    }
    const need = actionCount(act);
    const kept = normalizeIdList(selectedIds, need);
    const fill = pickRandomIds(Math.max(0, need - kept.length), kept);
    const ids = [...kept, ...fill].slice(0, need);
    if (ids.length < need) {
      draft.turnEndsAt = Date.now() + 1000;
      return;
    }
    const ok = await commitAction(ids, { force: true, remainingMs: 0, quiet: true });
    if (!ok) draft.turnEndsAt = endsAt; // 실패 시 다시 만료 상태로
  } catch (err) {
    console.error("draft timeout", err);
    draft.turnEndsAt = Date.now() + 1000;
  } finally {
    timeoutBusy = false;
  }
}

/* ───────── 동전 (선후공) ───────── */

function hideCoinUi() {
  const el = document.getElementById("draft-coin");
  if (el) el.hidden = true;
  coinBusy = false;
}

function showCoinUi({ title, body, imgRel, buttons }) {
  const root = document.getElementById("draft-coin");
  const titleEl = document.getElementById("draft-coin-title");
  const bodyEl = document.getElementById("draft-coin-body");
  const actions = document.getElementById("draft-coin-actions");
  const img = document.getElementById("draft-coin-img");
  coinBusy = true;
  root.hidden = false;
  titleEl.textContent = title;
  bodyEl.textContent = body;
  // assets/ 는 셸 정적 파일 — mediaUrl(data/ 보정)을 거치면 깨짐. 루트 절대경로로 고정
  if (img) {
    img.alt = title;
    const src = String(imgRel || "").replace(/^\//, "");
    img.src = src.startsWith("assets/") ? `/${src}` : src;
    img.onerror = () => {
      if (img.dataset.fallback === "1") return;
      img.dataset.fallback = "1";
      img.src = src.startsWith("assets/") ? src : `assets/${src.replace(/^.*\//, "")}`;
    };
  }
  actions.replaceChildren(...buttons.map((b) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `menu-button${b.primary ? " primary" : ""}`;
    btn.textContent = b.label;
    btn.addEventListener("click", () => b.onClick());
    return btn;
  }));
}

async function commitCoin(firstNick, secondNick) {
  const next = applyCoinResult(draft, firstNick, secondNick);
  selectedIds = [];
  hideCoinUi();
  await pushDraft(next);
  maybeAiTurn();
}

async function ensureCoinSeed() {
  if (!draft || draft.coinDone) return;
  if (draft.coinSeed && draft.coinChooser) return;
  const amHost = me === draft.host;
  // vsAi / demo: 로컬에서 즉시 시드
  // AI대전(demo/arena)만 항상 플레이어 선택 · 서버대전+AI는 동전 랜덤
  if (draft.vsAi || demoMode || amHost) {
    const seed = (Math.random() * 0xffffffff) >>> 0 || 1;
    const soloAi = demoMode || params.has("arena");
    const chooser = soloAi
      ? me
      : (Math.random() < 0.5 ? draft.host : draft.opp);
    const next = structuredClone(draft);
    next.coinSeed = seed;
    next.coinChooser = chooser;
    await pushDraft(next);
  }
}

async function runCoinFlow() {
  if (!draft || draft.coinDone) {
    hideCoinUi();
    return;
  }
  await ensureCoinSeed();
  // 시드 대기 (게스트)
  let guard = 0;
  while (draft && !draft.coinDone && (!draft.coinSeed || !draft.coinChooser) && guard++ < 80) {
    showCoinUi({
      title: t("coin.headsTitle"),
      body: t("coin.tailsWait"),
      imgRel: "assets/coin-front.png",
      buttons: [],
    });
    await new Promise((r) => setTimeout(r, 400));
    if (!demoMode) await pullRoom();
    else break;
  }
  if (!draft || draft.coinDone) {
    hideCoinUi();
    return;
  }
  if (!draft.coinSeed || !draft.coinChooser) {
    await ensureCoinSeed();
  }

  const chooser = String(draft.coinChooser || "");
  const iChoose = chooser === me;
  // 시드의 홀짝으로 앞/뒤 연출 (chooser가 이미 앞면 당첨자)
  const heads = true; // chooser = 앞면 당첨자 역할
  const imgRel = heads ? "assets/coin-front.png" : "assets/coin-back.png";

  if (iChoose) {
    await new Promise((resolve) => {
      showCoinUi({
        title: t("coin.headsTitle"),
        body: t("coin.headsPick"),
        imgRel,
        buttons: [
          {
            label: t("coin.first"),
            primary: true,
            onClick: async () => {
              await commitCoin(me, me === draft.host ? draft.opp : draft.host);
              resolve();
            },
          },
          {
            label: t("coin.second"),
            onClick: async () => {
              const other = me === draft.host ? draft.opp : draft.host;
              await commitCoin(other, me);
              resolve();
            },
          },
        ],
      });
    });
    return;
  }

  // 상대(또는 AI)가 고름
  if (draft.vsAi && chooser !== me) {
    const aiFirst = Math.random() < 0.5;
    const order = aiFirst ? t("coin.first") : t("coin.second");
    await new Promise((resolve) => {
      showCoinUi({
        title: t("coin.tailsTitle"),
        body: `${t("coin.tailsWait")}\n${t("coin.tailsResult", { order })}`,
        imgRel: "assets/coin-back.png",
        buttons: [{
          label: t("duel.confirm") || "OK",
          primary: true,
          onClick: async () => {
            if (aiFirst) await commitCoin(draft.opp, draft.host);
            else await commitCoin(draft.host, draft.opp);
            resolve();
          },
        }],
      });
    });
    return;
  }

  // PvP 대기
  showCoinUi({
    title: t("coin.tailsTitle"),
    body: t("coin.tailsWait"),
    imgRel: "assets/coin-back.png",
    buttons: [],
  });
  while (draft && !draft.coinDone) {
    await new Promise((r) => setTimeout(r, 500));
    if (!demoMode) await pullRoom();
  }
  hideCoinUi();
}

async function pullRoom() {
  if (demoMode || !roomId || applying || resigning) return;
  const rooms = await fetchRooms();
  const remote = rooms.find((r) => r.id === roomId);
  if (!remote) {
    // 상대 나가기(항복)로 방이 지워진 경우
    toast(t("duel.resignToastOpp"));
    stopChatSync();
    sessionStorage.removeItem(ROOM_ID_STORE);
    location.href = "server.html";
    return;
  }
  room = remote;
  // 상대가 이미 대전 진입을 열었으면 따라 들어감
  if (remote.match?.players?.[me] && remote.match?.players?.[remote.match?.opp || remote.match?.host]) {
    const remoteDraftPeek = normalizeDraft(remote.match?.draft, {
      host: remote.match?.host || remote.host,
      opp: remote.match?.opp,
      vsAi: remote.match?.vsAi,
      matchId: remote.match?.matchId,
    });
    if (remoteDraftPeek.duelStarting || (remoteDraftPeek.deckReady?.blue && remoteDraftPeek.deckReady?.red)) {
      draft = remoteDraftPeek;
      await startArenaDuel();
      return;
    }
  }
  const remoteDraft = normalizeDraft(remote.match?.draft, {
    host: remote.match?.host || remote.host,
    opp: remote.match?.opp,
    vsAi: remote.match?.vsAi,
    matchId: remote.match?.matchId,
  });
  const resignedBy = String(remoteDraft.resignedBy || remote.match?.resignedBy || "").trim();
  if (resignedBy && resignedBy !== me) {
    toast(t("duel.resignToastOpp"));
    stopChatSync();
    try {
      sessionStorage.removeItem(ROOM_ID_STORE);
      await deleteRoom(roomId);
    } catch { /* ignore */ }
    location.href = "server.html";
    return;
  }
  if (resignedBy && resignedBy === me) {
    stopChatSync();
    location.href = "server.html";
    return;
  }
  const prevStep = draft?.step;
  const prevDone = draft?.done;
  const prevCoin = draft?.coinDone;
  draft = remoteDraft;
  selectedIds = selectedIds.filter((id) => !isTaken(id));
  const act = currentAction();
  const need = actionCount(act);
  if (selectedIds.length > need) selectedIds = selectedIds.slice(0, need);
  renderAll();
  if (draft.coinDone && !prevCoin) hideCoinUi();
  if (draft.done && !prevDone) toast(t("draft.doneToast"));
  if (draft.coinDone && !draft.done && draft.step !== prevStep) maybeAiTurn();
  if (draft.done && bothDecksReady() && !enteringDuel) {
    await startArenaDuel();
  }
}

function demoExitHref() {
  return params.has("arena") ? "ai.html" : "server.html";
}

/** 확인 없이 로비로만 이동 (픽밴 완료 오버레이 등) */
function leave() {
  stopChatSync();
  location.href = demoMode ? demoExitHref() : (roomId ? "room.html" : "server.html");
}

/** 나가기 = 항복. 방에 resignedBy를 남긴 뒤 방을 지우고 로비로. */
async function resignAndLeave() {
  if (resigning) return;
  resigning = true;
  stopChatSync();
  if (demoMode) {
    location.href = demoExitHref();
    return;
  }
  if (roomId && room && draft && !draft.resignedBy) {
    const next = structuredClone(draft);
    next.resignedBy = me;
    next.resignedAt = Date.now();
    try {
      await pushDraft(next);
    } catch (err) {
      console.warn("draft resign push failed", err);
    }
  }
  try {
    if (roomId) {
      sessionStorage.removeItem(ROOM_ID_STORE);
      await deleteRoom(roomId);
    }
  } catch { /* ignore */ }
  location.href = "server.html";
}

function chatListEl() {
  return document.getElementById("draft-chat");
}

function formatChatLine(nick, text) {
  return `${String(nick || "?").trim()} : ${String(text || "").trim()}`;
}

function updateChatTabBadge(count) {
  const tab = document.getElementById("tab-chat");
  if (!tab) return;
  const n = Math.max(0, Number(count) || 0);
  tab.textContent = n > 0 ? t("game.tabChatCount", { n }) : t("game.tabChat");
  tab.classList.toggle("has-chat", n > 0);
}

function appendChatLines(chats, { replace = false } = {}) {
  const list = chatListEl();
  if (!list) return;
  const rows = Array.isArray(chats) ? chats : [];
  if (replace) {
    list.replaceChildren();
    for (const c of rows) {
      const li = document.createElement("li");
      li.className = "chat-line";
      li.textContent = formatChatLine(c.nick, c.text);
      list.append(li);
    }
  } else {
    const from = chatSync?.rendered || 0;
    for (let i = from; i < rows.length; i++) {
      const c = rows[i];
      const li = document.createElement("li");
      li.className = "chat-line";
      li.textContent = formatChatLine(c.nick, c.text);
      list.append(li);
    }
  }
  if (chatSync) chatSync.rendered = rows.length;
  list.scrollTop = list.scrollHeight;
  updateChatTabBadge(rows.length);
}

function stopChatSync() {
  if (chatSync?.stop) {
    try { chatSync.stop(); } catch { /* ignore */ }
  }
  chatSync = null;
}

function startChatSync(id, nick) {
  const rid = String(id || "").trim();
  const who = String(nick || "").trim();
  if (!rid || demoMode) return;
  if (chatSync?.roomId === rid && chatSync?.nick === who) return;
  stopChatSync();
  chatSync = { roomId: rid, nick: who, stop: null, rendered: 0 };
  appendChatLines([], { replace: true });
  chatSync.stop = watchPvpChat(rid, (chats) => {
    if (!chatSync || chatSync.roomId !== rid) return;
    const rows = Array.isArray(chats) ? chats : [];
    if (rows.length < chatSync.rendered) appendChatLines(rows, { replace: true });
    else appendChatLines(rows);
  });
}

function setupChat() {
  const input = document.getElementById("chat-input");
  if (!input) return;
  updateChatTabBadge(0);
  input.addEventListener("keydown", async (e) => {
    if (e.key !== "Enter") return;
    const text = input.value.trim();
    if (!text) return;
    e.preventDefault();
    const nick = (chatSync?.nick || me || "?").trim() || "?";
    const rid = chatSync?.roomId || (!demoMode ? roomId : "");
    input.value = "";
    if (rid) {
      try {
        const res = await postPvpChat(rid, nick, text);
        if (Array.isArray(res?.chats)) appendChatLines(res.chats, { replace: true });
        else if (!chatSync) startChatSync(rid, nick);
      } catch (err) {
        console.warn("draft chat post failed", err);
        const list = chatListEl();
        if (list) {
          const li = document.createElement("li");
          li.className = "chat-line";
          li.textContent = formatChatLine(nick, text);
          list.append(li);
          list.scrollTop = list.scrollHeight;
          updateChatTabBadge(list.children.length);
        }
      }
      return;
    }
    const list = chatListEl();
    if (!list) return;
    const li = document.createElement("li");
    li.className = "chat-line";
    li.textContent = formatChatLine(nick, text);
    list.append(li);
    list.scrollTop = list.scrollHeight;
    updateChatTabBadge(list.children.length);
  });
}

async function boot() {
  applyI18n();
  setupTextSize();
  setupSideSettings();
  setupChat();
  if (!roomId) {
    toast(t("draft.noRoom"));
    location.href = "server.html";
    return;
  }
  if (!demoMode) sessionStorage.setItem(ROOM_ID_STORE, roomId);
  const { cards: map } = await loadCards();
  cards = map;
  await loadDraftElo();
  battlePool = [...cards.values()]
    .filter(isBanPickPoolCard)
    .sort(handOrder);
  creamatePool = [...cards.values()]
    .filter(isDeckCreamateCard)
    .sort(handOrder);
  if (battlePool[0]) showCardInfo(battlePool[0]);

  if (demoMode) {
    const aiNick = t("draft.aiOpp");
    draft = createDraftState({
      host: me,
      opp: aiNick,
      vsAi: true,
      matchId: "demo-draft",
    });
    room = {
      id: roomId,
      name: "Demo Arena",
      host: me,
      status: "게임중",
      match: {
        mode: "draft",
        roomId,
        host: me,
        opp: aiNick,
        vsAi: true,
        matchId: draft.matchId,
        draft,
      },
    };
  } else {
    const rooms = await fetchRooms();
    room = rooms.find((r) => r.id === roomId) || null;
    if (!room?.match || room.match.mode !== "draft") {
      toast(t("draft.noDraft"));
      location.href = "room.html";
      return;
    }
    draft = normalizeDraft(room.match.draft, {
      host: room.match.host || room.host,
      opp: room.match.opp,
      vsAi: room.match.vsAi,
      matchId: room.match.matchId,
    });
  }

  renderAll();
  if (!demoMode) startChatSync(roomId, me);

  // 개발: ?demo&deckbuild → 밴픽 스킵 후 덱구성 / 그 외(실전·?demo·?demo&banpick) → 코인·밴픽
  const wantDeckbuild = demoMode && params.has("deckbuild");
  if (wantDeckbuild && !draft?.done) {
    await skipBanPickToDeckbuild();
  } else if (!draft?.done) {
    renderAll();
    await runCoinFlow();
  } else {
    hideCoinUi();
    deckbuildReady = false;
    renderAll();
  }

  const tryLock = () => {
    lockIn().catch((err) => {
      console.error(err);
      toast(t("draft.lockFail"));
    });
  };
  document.getElementById("draft-lock").addEventListener("click", tryLock);
  // 우클릭 = 현재 왼쪽클릭 선택분 확정 (우클릭한 카드로 선택을 바꾸지 않음)
  document.getElementById("draft-pool").addEventListener("contextmenu", (e) => {
    e.preventDefault();
    tryLock();
  });
  document.getElementById("draft-leave").addEventListener("click", () => {
    resignAndLeave().catch((err) => console.error(err));
  });
  document.getElementById("draft-done-ok")?.addEventListener("click", leave);
  setupDeckeditControls();

  window.setInterval(() => {
    renderTimer();
    if (draft?.done) renderDeckStatus();
    if (
      draft
      && draft.coinDone
      && !draft.done
      && !timeoutBusy
      && !aiActing
      && canAutoPick()
      && Date.now() >= Number(draft.turnEndsAt || 0)
    ) {
      onTimeout().catch((err) => console.error(err));
    }
  }, 250);
  if (!demoMode) {
    window.setInterval(() => {
      pullRoom().catch(() => {});
    }, 1200);
  }

  loadSounds().then(() => playBgm("arena"));
}

boot().catch((err) => {
  console.error(err);
  toast(t("draft.bootFail"));
});
