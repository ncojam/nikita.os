import { el, store } from "../core/util.js";
import "../i18n/thawlab.js";
import { notify } from "../ui/notify.js";
import { WM } from "../wm.js";
import {
  DEFAULT_REPEAT, FPS, OLD_DEFAULT_RATING, RATING_PRESETS, autoPick, comboFrames, comboScore, compileRating, groundTiming, ptsPerSec, setBaseStat, timing,
} from "./thawlab-model.js";

/* ================= THAW Lab: тайминги триков reTHAWed =================
 * Три окна на одно состояние:
 *   • главное — таблица (полоска времени у каждого трика, свой рейтинг-формула), сравнение, гайд;
 *   • «Анимация» — открывается кликом по трику рядом с главным; ↑/↓ листают трики в порядке таблицы.
 *     Пока это макет: манекен появится, когда расшифруем ключевые кадры .ska;
 *   • «Сет» — арсенал по вкладкам (флипы / грэбы / спешлы) + сборщик комбо и отчёт .md.
 *     Трик перетаскивается строкой из таблицы в окно сета (или кнопкой ＋).
 * Данные — /apps/thawlab/tricks.json и ground.json: параметры из скриптов и анимаций.
 * Модель и пересчёт под стат — thawlab-model.js. Состояние посетителя — store("thawlab.*").
 */
const DATA_URL = "/apps/thawlab/tricks.json";
const GROUND_URL = "/apps/thawlab/ground.json";
const CAT = { flip: "Флип", grab: "Грэб", grind: "Грайнд", manual: "Мэнюал", other: "Другое" };
const GROUND_EVENT = {
  score: "Показ очков",
  beforeAnimCheck: "Начало проверки анимации",
  nextManual: "Проверка очереди мэнюалов",
  grindRelease: "Подключение GrindRelease",
};
const DIRECTION = {
  Up: "↑", Down: "↓", Left: "←", Right: "→",
  UpRight: "↗", DownRight: "↘", UpLeft: "↖", DownLeft: "↙",
};
const BAR_MAX = 120;   // шкала полосок в таблице, кадров (длиннее — обрезаем со стрелкой)
const DRAG_TYPE = "application/x-thawlab-trick";
const groundSeconds = n => Number.isFinite(n) ? Math.min(10, Math.max(0.5, n)) : 1;

// трики, которые ценны не очками, а тем, что дают в комбо
const UTILITY = {
  "Hot Rod": "Спешл-мэнюал, разгоняет скейтера — восстанавливает скорость посреди комбо",
  "Jango Jump Jet": "Спешл-грэб, подбрасывает вверх на ранце — больше воздуха, больше триков",
};

const TABS = [["tricks", "📋 Трики"], ["compare", "📊 Сравнение"], ["guide", "📖 Гайд"]];
const SET_TABS = [["flip", "🛹 Флипы"], ["grab", "✋ Грэбы"], ["special", "★ Спешлы"], ["combo", "🧮 Комбо"]];

let data = null;
const S = {
  tab: "tricks", stat: 1.3, sos: true, groundSeconds: 1,
  q: "", cat: "all", specials: true, timedOnly: false, hidden: false,
  sort: "rating", dir: -1,
  formula: RATING_PRESETS[0][1], showFormula: false, N: 10, B: 20000,
  compare: [], combo: [], arsenal: { flip: [], grab: [], special: [] },
  repeat: DEFAULT_REPEAT.slice(), budget: 2.5, autoSpecials: false, autoGrabs: true, fromArsenal: true,
  similarOf: null, tol: 3,
  setTab: "flip", current: null,
};
let rating = compileRating(S.formula);
const rate = (t, m) => rating(t, m, S.N, S.B);
let order = [];   // id триков в текущем порядке таблицы — для ↑/↓

const load = (k, d) => store.get("thawlab." + k, d);
const save = (k, v) => store.set("thawlab." + k, v);

const byId = id => data.tricks.find(t => t.id === id);
const fr = x => x == null ? "—" : (Math.round(x * 10) / 10).toLocaleString(globalThis.NOS_LOCALE);
const sec = f => (f / FPS).toLocaleString(globalThis.NOS_LOCALE, { maximumFractionDigits: 2 }) + " с";
const int = x => x == null ? "—" : Math.round(x).toLocaleString(globalThis.NOS_LOCALE);
const tm = t => timing(t, S.stat, S.sos);
const catalogTiming = t => groundTiming(t, Math.round(S.groundSeconds * FPS)) ?? tm(t);
const label = t => t.n + (t.v ? ` (${t.v})` : "");
const slotOf = t => t.sp ? "special" : t.c === "flip" ? "flip" : t.c === "grab" ? "grab" : null;
const SLOT_NAME = { flip: "Флипы", grab: "Грэбы", special: "Спешлы" };

let mainWin = null, body = null, tabBtns = {};
let setWin = null, setBody = null;
let animWin = null, animRender = null;

async function ensureData() {
  if (data) return;
  const [air, ground] = await Promise.all([DATA_URL, GROUND_URL].map(async url => {
    const r = await fetch(url, { cache: "no-cache" });
    if (!r.ok) throw new Error(url + " · HTTP " + r.status);
    return r.json();
  }));
  const manuals = new Map(ground.manuals.map(t => [t.id, t]));
  const knownIds = new Set(air.tricks.map(t => t.id));
  data = {
    meta: air.meta,
    tricks: [
      ...air.tricks.map(t => manuals.has(t.id) ? { ...t, ground: manuals.get(t.id).ground } : t),
      ...ground.manuals.filter(t => !knownIds.has(t.id)),
      ...ground.grinds,
    ],
  };
  setBaseStat(data.meta.stat);
  const ar = load("arsenal", null) || {};
  Object.assign(S, {
    tab: TABS.some(([k]) => k === load("tab")) ? load("tab") : "tricks",
    stat: load("stat", data.meta.stat), sos: load("sos", true),
    groundSeconds: groundSeconds(load("groundSeconds", 1)),
    compare: load("compare", []).filter(byId),
    combo: (load("combo", null) ?? load("set", [])).filter(byId),
    arsenal: { flip: (ar.flip || []).filter(byId), grab: (ar.grab || []).filter(byId), special: (ar.special || []).filter(byId) },
    repeat: load("repeat", DEFAULT_REPEAT.slice()), N: load("N", 10), B: load("B", 20000),
    formula: [null, OLD_DEFAULT_RATING].includes(load("formula", null)) ? S.formula : load("formula"),
    setTab: load("setTab", "flip"),
  });
  try { rating = compileRating(S.formula); } catch { S.formula = RATING_PRESETS[0][1]; rating = compileRating(S.formula); }
}

// одно изменение — перерисовать всё открытое
function refresh() {
  if (body?.isConnected) renderTab();
  if (setBody?.isConnected) renderSet();
  animRender?.();
}

// поставить окно рядом с главным (справа, если влезает, иначе слева)
// места мало — главное окно уезжает к левому краю, боковое встаёт к правому (может чуть перекрыть)
function placeBeside(w) {
  if (!mainWin?.node.isConnected || mainWin.maximized || matchMedia("(max-width: 640px)").matches) return;
  const n = { width: w.node.offsetWidth, height: w.node.offsetHeight };   // без учёта анимации появления
  let m = mainWin.node.getBoundingClientRect();
  if (m.right + 8 + n.width > innerWidth - 8 && m.left > 8) {
    mainWin.node.style.left = "8px";
    m = mainWin.node.getBoundingClientRect();
  }
  const left = Math.min(m.right + 8, innerWidth - n.width - 8);
  // второе боковое окно — чуть ниже первого, чтобы заголовки не слиплись
  const other = [animWin, setWin].find(o => o && o !== w && o.node.isConnected);
  const top = m.top + (other ? 44 : 0);
  w.node.style.left = Math.max(8, left) + "px";
  w.node.style.top = Math.max(8, Math.min(top, innerHeight - n.height - 70)) + "px";
}

/* ================= главное окно ================= */
export async function openThawLab() {
  mainWin = WM.open({ title: "THAW Lab", icon: "🛹", width: 1060, height: 680, key: "thawlab",
    async render(c, w) {
      c.classList.add("tl");
      c.append(el("div", { className: "tl-loading", textContent: "Загружаю данные триков…" }));
      try { await ensureData(); } catch (e) {
        c.replaceChildren(el("div", { className: "tl-loading", textContent: "⚠ Не удалось загрузить данные: " + e.message }));
        return;
      }
      build(c);
      w.onKey = e => { if (S.tab === "tricks") stepKey(e); };
    } });
}

function build(c) {
  const statVal = el("span", { className: "tl-statval" });
  const slider = el("input", { type: "range", min: 1, max: 1.3, step: 0.01, value: S.stat });
  const showStat = () => { statVal.textContent = "×" + Number(S.stat).toFixed(2); };
  slider.oninput = () => { S.stat = +slider.value; showStat(); save("stat", S.stat); refresh(); };
  showStat();
  const sos = el("input", { type: "checkbox", checked: S.sos });
  sos.onchange = () => { S.sos = sos.checked; save("sos", S.sos); refresh(); };
  const duration = el("input", { type: "number", className: "tl-input small", min: 0.5, max: 10, step: 0.1, value: S.groundSeconds });
  duration.onchange = () => {
    S.groundSeconds = groundSeconds(duration.valueAsNumber);
    duration.value = S.groundSeconds;
    save("groundSeconds", S.groundSeconds);
    refresh();
  };

  tabBtns = {};
  const tabs = el("div", { className: "tl-tabs" }, ...TABS.map(([k, name]) => {
    const b = el("button", { className: "tl-tab", textContent: name });
    b.onclick = () => { S.tab = k; save("tab", k); renderTab(); };
    tabBtns[k] = b;
    return b;
  }));
  const setBtn = el("button", { className: "tl-btn primary", textContent: "🧩 Сет", title: "Арсенал и сборщик комбо — в отдельном окне" });
  setBtn.onclick = () => openSet();
  const head = el("div", { className: "tl-head" }, tabs,
    el("label", { className: "tl-stat", title: "Множитель скорости флипов от стата скейтера. Полные статы — 1,3 (упирается в потолок скорости)" },
      el("span", { textContent: "Стат флипов" }), slider, statVal),
    el("label", { className: "tl-check", title: "Влияет ли стат на скорость спешл-флипов. По скрипту — да, но замер The 900 (TH4) говорит, что нет" },
      sos, el("span", { textContent: "и на спешлы" })),
    el("label", { className: "tl-stat", title: "Время от входа до выхода для расчёта очков/с мэнюалов и грайндов" },
      el("span", { textContent: "Наземный трюк, с" }), duration),
    setBtn);
  body = el("div", { className: "tl-body" });
  c.replaceChildren(head, body);
  renderTab();
}

function renderTab() {
  for (const [k, b] of Object.entries(tabBtns)) b.classList.toggle("on", k === S.tab);
  const f = { tricks: renderTricks, compare: renderCompare, guide: renderGuide }[S.tab] || renderTricks;
  const keep = S.tab === "tricks" ? body.querySelector(".tl-tablewrap")?.scrollTop : 0;
  body.classList.toggle("fixed", S.tab === "tricks");   // у таблицы своя прокрутка, шапка стоит
  body.replaceChildren(f());
  const tw = body.querySelector(".tl-tablewrap");
  if (tw && keep) tw.scrollTop = keep;
}

/* ---------- 📋 таблица ---------- */
const COLS = [
  ["name", "Трик", t => label(t)],
  ["cat", "Тип", t => CAT[t.c]],
  ["s", "Очки", t => t.s],
  ["total", "Время / события", (t, m) => m?.total],
  ["cancel", "Неотм.", (t, m) => m?.ground ? m.scoreAt : m?.cancel],
  ["tail", "Хвост", (t, m) => m?.ground ? m.afterScore : m ? m.total - m.cancel : null],
  ["pps", "Очки/с", (t, m) => m ? ptsPerSec(t, m) : null],
  ["rating", "Рейтинг", (t, m) => rate(t, m)],
];

function renderTricks() {
  const wrap = el("div", { className: "tl-pane fill" });
  const search = el("input", { type: "text", className: "tl-input", placeholder: "Поиск по названию…", value: S.q });
  const cat = el("select", { className: "tl-input" },
    ...[["all", "Все типы"], ["flip", "Флипы"], ["grab", "Грэбы"], ["grind", "Грайнды"], ["manual", "Мэнюалы"], ["other", "Другое"]]
      .map(([v, n]) => el("option", { value: v, textContent: n, selected: S.cat === v })));
  const sp = el("input", { type: "checkbox", checked: S.specials });
  const timed = el("input", { type: "checkbox", checked: S.timedOnly });
  const hid = el("input", { type: "checkbox", checked: S.hidden });
  const fBtn = el("button", { className: "tl-btn" + (S.showFormula ? " on" : ""), textContent: "⚙ Рейтинг" });
  const table = el("div", { className: "tl-tablewrap" });
  const count = el("span", { className: "tl-muted" });

  const draw = () => {
    let rows = data.tricks.map(t => ({ t, m: catalogTiming(t) }));
    const q = S.q.trim().toLowerCase();
    rows = rows.filter(({ t, m }) =>
      (!q || label(t).toLowerCase().includes(q)) && (S.cat === "all" || t.c === S.cat) &&
      (S.specials || !t.sp) && (!S.timedOnly || (m && !m.ground) || t.ground?.events) && (S.hidden || !t.h));
    const col = COLS.find(c => c[0] === S.sort) || COLS[7];
    rows.sort((a, b) => {
      const x = col[2](a.t, a.m), y = col[2](b.t, b.m);
      if (x == null && y == null) return label(a.t).localeCompare(label(b.t));
      if (x == null) return 1; if (y == null) return -1;
      return (typeof x === "string" ? x.localeCompare(y) : x - y) * S.dir;
    });
    order = rows.map(r => r.t.id);
    count.textContent = rows.length + " шт.";
    const groundOnly = S.cat === "grind" || S.cat === "manual";
    const th = COLS.map(([k, name]) => {
      const caption = groundOnly ? ({ cancel: "До очков", tail: "После очков" }[k] ?? name) : name;
      const h = el("th", { textContent: caption + (S.sort === k ? (S.dir > 0 ? " ▲" : " ▼") : ""), className: k === "total" ? "bar" : "" });
      h.onclick = () => { if (S.sort === k) S.dir *= -1; else { S.sort = k; S.dir = k === "name" || k === "cat" ? 1 : -1; } draw(); };
      return h;
    });
    const tbody = el("tbody", {}, ...rows.map(({ t, m }) => trickRow(t, m)));
    table.replaceChildren(el("table", { className: "tl-table" }, el("thead", {}, el("tr", {}, ...th, el("th", {}))), tbody));
  };
  search.oninput = () => { S.q = search.value; draw(); };
  cat.onchange = () => { S.cat = cat.value; draw(); };
  sp.onchange = () => { S.specials = sp.checked; draw(); };
  timed.onchange = () => { S.timedOnly = timed.checked; draw(); };
  hid.onchange = () => { S.hidden = hid.checked; draw(); };
  fBtn.onclick = () => { S.showFormula = !S.showFormula; renderTab(); };

  wrap.append(el("div", { className: "tl-bar" }, search, cat,
    el("label", { className: "tl-check" }, sp, el("span", { textContent: "спешлы" })),
    el("label", { className: "tl-check" }, timed, el("span", { textContent: "только с таймингом" })),
    el("label", { className: "tl-check", title: "Трики, которые есть в файлах игры, но ниоткуда не выдаются игроку (в меню их не найти)" },
      hid, el("span", { textContent: "скрытые" })), count, fBtn));
  if (S.showFormula) wrap.append(formulaPanel(draw));
  wrap.append(el("div", { className: "tl-hint", textContent: "Синий участок — неотменяемая часть, штриховка — хвост. Зелёная полоска — выбранное время наземного трюка, отметки — события QB. Очки/с и рейтинг наземных трюков рассчитаны по базовым очкам." }),
    table);
  draw();
  return wrap;
}

function formulaPanel(redraw) {
  const input = el("input", { type: "text", className: "tl-input mono", value: S.formula, spellcheck: false });
  const err = el("span", { className: "tl-err" });
  const apply = src => {
    try { rating = compileRating(src); S.formula = src; save("formula", src); err.textContent = ""; input.value = src; redraw(); animRender?.(); }
    catch (e) { err.textContent = "⚠ " + e.message; }
  };
  input.onchange = () => apply(input.value);
  const presets = RATING_PRESETS.map(([name, f]) => {
    const b = el("button", { className: "tl-btn small" + (f === S.formula ? " on" : ""), textContent: name, title: f });
    b.onclick = () => { apply(f); for (const x of b.parentNode.children) x.classList.toggle("on", x === b); };
    return b;
  });
  const num = (key, min, max, stepV) => {
    const i = el("input", { type: "number", className: "tl-input small", min, max, step: stepV, value: S[key] });
    i.onchange = () => { S[key] = Math.max(min, Math.min(max, +i.value || 0)); i.value = S[key]; save(key, S[key]); redraw(); animRender?.(); };
    return i;
  };
  return el("div", { className: "tl-formula" },
    el("div", { className: "tl-bar" }, el("b", { textContent: "Рейтинг =" }), input, err),
    el("div", { className: "tl-bar" }, el("span", { className: "tl-muted", textContent: "Готовые:" }), ...presets),
    el("div", { className: "tl-bar" }, el("span", { textContent: "Типичное комбо: множитель N =" }), num("N", 0, 200, 1),
      el("span", { textContent: "сумма очков B =" }), Object.assign(num("B", 0, 10_000_000, 1000), { style: "width:110px" })),
    el("div", { className: "tl-hint", textContent:
      "«Вклад в комбо»: итог = сумма очков × множитель. Трик, вставленный в комбо с множителем N и суммой B, добавляет к итогу s·(N+1) + B — " +
      "второе слагаемое не зависит от его очков: любой трик поднимает множитель и «умножает» всё уже набранное. Делим на неотменяемое время. " +
      "Поэтому в длинном комбо короткие трики ценнее, чем видно по очкам/с; при N = 0 и B = 0 рейтинг совпадает с очками/с. " +
      "Переменные: s, lock, tail, total, pps, blend, intro, sp (1 у спешла), N, B. У наземных триков lock и total равны выбранной длительности, tail — время после показа очков, blend и intro неизвестны. " +
      "Функции: min, max, pow, sqrt, log, abs, round." }));
}

function trickRow(t, m) {
  const name = el("td", { className: "tl-name" }, el("span", { textContent: t.n }));
  if (t.v) name.append(el("span", { className: "tl-var", textContent: t.v }));
  if (t.sp) name.append(el("span", { className: "tl-tag sp", textContent: "спешл", title: "Нужна полная шкала спешла" }));
  if (t.h) name.append(el("span", { className: "tl-tag hid", textContent: "скрыт", title: "Есть в файлах игры, но ниоткуда не выдаётся — в меню триков его нет" }));
  if (UTILITY[t.n]) name.append(el("span", { className: "tl-tag ut", textContent: "🔧 польза", title: UTILITY[t.n] }));
  if (t.ground?.flatland) name.append(el("span", { className: "tl-tag", textContent: "flatland" }));
  if (t.ground?.tap) name.append(el("span", { className: "tl-tag", textContent: "grind tap" }));
  const notes = [];
  if (t.hold) notes.push("держится, пока зажата кнопка");
  if (t.p2) notes.push("две анимации подряд");
  if (t.c === "grab") notes.push("минимум при мгновенном отпускании; удержание даёт очки");
  if (notes.length) name.title = notes.join("; ");

  const inCmp = S.compare.includes(t.id), slot = slotOf(t), inAr = slot && S.arsenal[slot].includes(t.id);
  const cmp = el("button", { className: "tl-mini" + (inCmp ? " on" : ""), textContent: "⇄", title: "В сравнение" });
  cmp.onclick = e => { e.stopPropagation(); toggle(S.compare, t.id); save("compare", S.compare); renderTab(); };
  const add = el("button", { className: "tl-mini" + (inAr ? " on" : ""), textContent: inAr ? "✓" : "＋",
    title: slot ? (inAr ? "Убрать из сета" : `В сет: ${SLOT_NAME[slot]}`) : "Этот тип в сет пока не входит" });
  const canAdd = !!slot && !!m && !m.ground;
  add.disabled = !canAdd;
  add.onclick = e => { e.stopPropagation(); if (inAr) dropFromArsenal(t.id); else addToArsenal(t); };

  const num = (key, fmt = fr) => fmt(COLS.find(col => col[0] === key)[2](t, m));
  const scoreTime = (value, tip, suffix) => el("td", { className: "num", title: tip },
    value == null ? "неизв." : fr(value),
    value != null && S.cat === "all" ? el("small", { className: "tl-ground-caption", textContent: suffix }) : "");
  const r = el("tr", { className: (m ? "" : "tl-dim") + (S.current === t.id ? " cur" : ""), draggable: canAdd },
    name, el("td", { textContent: CAT[t.c] }), el("td", { className: "num", textContent: int(t.s) }),
    el("td", { className: "bar" }, miniBar(t, m)),
    m?.ground ? scoreTime(m.scoreAt, "Кадры до показа очков в стандартной ветке QB", "до очков")
      : el("td", { className: "num", textContent: num("cancel") }),
    m?.ground ? scoreTime(m.afterScore, "Кадры от показа очков до конца выбранного времени", "после очков")
      : el("td", { className: "num", textContent: num("tail") }),
    el("td", { className: "num", textContent: num("pps", int), title: m?.ground ? groundScoreTip(t, m) : "" }),
    el("td", { className: "num strong", textContent: num("rating", fmtRating), title: m?.ground ? groundScoreTip(t, m) : "" }),
    el("td", { className: "tl-acts" }, cmp, add));
  r.dataset.id = t.id;
  r.onclick = () => openAnim(t.id);
  r.ondragstart = e => { e.dataTransfer.setData(DRAG_TYPE, t.id); e.dataTransfer.setData("text/plain", label(t)); e.dataTransfer.effectAllowed = "copy"; };
  return r;
}
const fmtRating = v => v == null ? "—" : Math.abs(v) >= 100 ? int(v) : fr(v);

function groundScoreTip(t, m) {
  if (!Number.isFinite(t.s)) return "Базовые очки этой ветки неизвестны";
  if (m.scoreAt > m.total) return "Увеличь длительность до показа очков";
  return `Из базовых очков за ${sec(m.total)}. Очки за удержание пока не измерены.`;
}

function groundMarkers(track, events, max) {
  const frames = new Map([[0, ["Вход"]]]);
  for (const [key, frame] of Object.entries(events)) {
    if (!frames.has(frame)) frames.set(frame, []);
    frames.get(frame).push(GROUND_EVENT[key]);
  }
  const tips = [];
  for (const [frame, names] of frames) {
    const tip = `${fr(frame)} кадр · ${names.join(" / ")}`;
    track.append(el("i", { className: "tl-event", style: `left:${Math.min(frame / max, 1) * 100}%`, title: tip }));
    tips.push(tip);
  }
  track.title = tips.join("\n");
}

function miniBar(t, m) {
  const b = el("div", { className: "tl-mbar" });
  if (!m) return b;
  if (m.ground) {
    groundTrack(b, t, m, BAR_MAX);
    return el("div", { className: "tl-ground-time" }, b,
      el("small", { className: "tl-muted", textContent: `${sec(m.total)} · ${fr(m.total)} кадр` }));
  }
  const pc = f => Math.min(f, BAR_MAX) / BAR_MAX * 100 + "%";
  if (m.intro) b.append(el("i", { className: "intro", style: `left:0;width:${pc(m.intro)}` }));
  b.append(el("i", { className: "lock", style: `left:${pc(m.intro || 0)};width:calc(${pc(m.cancel)} - ${pc(m.intro || 0)})` }));
  b.append(el("i", { className: "tail", style: `left:${pc(m.cancel)};width:calc(${pc(m.total)} - ${pc(m.cancel)})` }));
  if (m.total > BAR_MAX) b.append(el("span", { className: "over", textContent: "▸" }));
  b.title = `Всего ${fr(m.total)} кадр: неотменяемо ${fr(m.cancel)}, хвост ${fr(m.total - m.cancel)}`;
  return b;
}

function groundTrack(track, t, m, max) {
  const time = `Выбранная длительность: ${sec(m.total)}`;
  track.append(el("i", { className: "tl-ground-span", style: `width:${Math.min(m.total / max, 1) * 100}%`, title: time }));
  if (t.ground?.events) groundMarkers(track, t.ground.events, max);
  track.title = track.title ? `${time}\n${track.title}` : time;
  if (m.total > max) track.append(el("span", { className: "over", textContent: "▸" }));
}

const toggle = (arr, id) => { const i = arr.indexOf(id); if (i < 0) arr.push(id); else arr.splice(i, 1); };

// ↑/↓ — соседний трик в порядке таблицы
function stepKey(e) {
  if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
  e.preventDefault();
  step(e.key === "ArrowUp" ? -1 : 1);
}
function step(d) {
  if (!order.length) return;
  const i = order.indexOf(S.current);
  const j = i < 0 ? 0 : Math.max(0, Math.min(order.length - 1, i + d));
  openAnim(order[j]);
}

/* ---------- 📊 сравнение ---------- */
function timeline(items) {
  const max = Math.max(30, ...items.map(({ t, m }) => Math.max(
    m ? m.total + (m.blend ?? 0) : 0, ...Object.values(t.ground?.events || {}),
  )));
  const scale = el("div", { className: "tl-scale" });
  for (let f = 0; f <= max; f += max > 300 ? 60 : max > 120 ? 30 : 10)
    scale.append(el("span", { textContent: f, style: `left:${f / max * 100}%` }));
  const rows = items.map(({ t, m, extra }) => {
    const track = el("div", { className: "tl-track" });
    if (m?.ground) groundTrack(track, t, m, max);
    else if (m) {
      const seg = (from, len, cls, tip) => track.append(el("div", { className: "tl-seg " + cls, title: tip,
        style: `left:${from / max * 100}%;width:${Math.max(len, 0) / max * 100}%` }));
      if (m.intro) seg(0, m.intro, "intro", `Вступление: ${fr(m.intro)} кадр`);
      seg(m.intro || 0, m.cancel - (m.intro || 0), "lock", `Неотменяемо: ${fr(m.cancel)} кадр`);
      seg(m.cancel, m.total - m.cancel, "tail", `Хвост: ${fr(m.total - m.cancel)} кадр`);
      track.append(el("div", { className: "tl-blend", style: `left:${(m.cancel + m.blend) / max * 100}%`,
        title: `Так глаз увидит переход в следующий трик (+${fr(m.blend)} кадр смешивания)` }));
    }
    return el("div", { className: "tl-tlrow" },
      el("div", { className: "tl-tlname", title: label(t) }, el("b", { textContent: label(t) }),
        el("span", { className: "tl-muted", textContent: m
          ? ` ${int(t.s)} очк · ${m.ground ? sec(m.total) : fr(m.cancel) + " кадр"} · ${int(ptsPerSec(t, m))} оч/с`
          : " тайминг не определён" })),
      track, extra || el("span"));
  });
  return el("div", { className: "tl-timeline" }, el("div", { className: "tl-tlrow head" }, el("span"), scale, el("span")), ...rows);
}

function renderCompare() {
  const wrap = el("div", { className: "tl-pane" });
  const legend = el("div", { className: "tl-legend" },
    el("span", { className: "tl-seg intro" }), "вступление ",
    el("span", { className: "tl-seg lock" }), "неотменяемо ",
    el("span", { className: "tl-seg tail" }), "хвост (отменяется следующим триком) ",
    el("span", { className: "tl-blend inline" }), "где глаз видит переход",
    el("span", { className: "tl-event inline" }), "событие скрипта");

  const items = S.compare.map(byId).filter(Boolean).map(t => {
    const rm = el("button", { className: "tl-mini", textContent: "✕", title: "Убрать" });
    rm.onclick = () => { toggle(S.compare, t.id); save("compare", S.compare); renderTab(); };
    const m = catalogTiming(t);
    const sim = el("button", { className: "tl-mini" + (S.similarOf === t.id ? " on" : ""), textContent: "≈", title: "Похожие по времени", disabled: !m || m.ground });
    sim.onclick = () => { S.similarOf = S.similarOf === t.id ? null : t.id; renderTab(); };
    return { t, m, extra: el("span", { className: "tl-acts" }, sim, rm) };
  });

  wrap.append(el("div", { className: "tl-hint", textContent: "Добавляй трики кнопкой ⇄ в таблице. Кнопка ≈ ищет трики с почти таким же временем — и показывает, какой из них даёт больше очков." }), legend);
  if (!items.length) wrap.append(el("div", { className: "tl-empty", textContent: "Пока пусто — выбери трики во вкладке «Трики»." }));
  else wrap.append(timeline(items));

  const base = S.similarOf && byId(S.similarOf);
  const bm = base && tm(base);
  if (bm) {
    const tol = el("input", { type: "number", className: "tl-input small", min: 0, max: 30, step: 1, value: S.tol });
    tol.onchange = () => { S.tol = Math.max(0, +tol.value || 0); renderTab(); };
    const near = data.tricks.map(t => ({ t, m: tm(t) }))
      .filter(({ t, m }) => m && t.id !== base.id && Math.abs(m.cancel - bm.cancel) <= S.tol && (S.specials || !t.sp) && (S.hidden || !t.h))
      .sort((a, b) => b.t.s - a.t.s).slice(0, 25)
      .map(({ t, m }) => {
        const add = el("button", { className: "tl-mini", textContent: "⇄", title: "В сравнение" });
        add.onclick = () => { if (!S.compare.includes(t.id)) S.compare.push(t.id); save("compare", S.compare); renderTab(); };
        return { t, m, extra: el("span", { className: "tl-acts" }, add) };
      });
    wrap.append(el("h3", { className: "tl-h" }, `Похожие на «${label(base)}» (${fr(bm.cancel)} кадр ± `, tol, ")"));
    wrap.append(near.length ? timeline(near) : el("div", { className: "tl-empty", textContent: "Ничего в этом окне." }));
  }
  return wrap;
}

/* ================= окно «Анимация» (макет) ================= */
function openAnim(id) {
  S.current = id;
  for (const r of body?.querySelectorAll("tr.cur") || []) r.classList.remove("cur");
  body?.querySelector(`tr[data-id="${CSS.escape(id)}"]`)?.classList.add("cur");
  if (animWin?.node.isConnected) { animRender(); WM.focus(animWin); return; }

  let raf = 0, t0 = performance.now(), playing = true, speed = 1;
  animWin = WM.open({ title: "Анимация", icon: "🎬", width: 440, height: 560, key: "thawlab-anim",
    render(c, w) {
      c.classList.add("tl", "tl-anim");
      const title = el("div", { className: "tl-an-title" });
      const up = el("button", { className: "tl-mini", textContent: "↑", title: "Предыдущий трик (↑)", onclick: () => step(-1) });
      const down = el("button", { className: "tl-mini", textContent: "↓", title: "Следующий трик (↓)", onclick: () => step(1) });
      const stage = el("div", { className: "tl-an-stage" });
      stage.innerHTML = MANNEQUIN;   // своя разметка
      const track = el("div", { className: "tl-track big" });
      const head = el("div", { className: "tl-an-head" });
      const time = el("div", { className: "tl-an-time" });
      const facts = el("div", { className: "tl-an-facts" });
      const play = el("button", { className: "tl-btn", textContent: "⏸" });
      play.onclick = () => { playing = !playing; play.textContent = playing ? "⏸" : "▶"; t0 = performance.now() - pos / speed / FPS * 1000; };
      const spd = el("select", { className: "tl-input" }, ...[1, 0.5, 0.25].map(v => el("option", { value: v, textContent: v + "×" })));
      spd.onchange = () => { t0 = performance.now() - pos / +spd.value / FPS * 1000; speed = +spd.value; };
      let pos = 0, m = null;

      const controls = el("div", { className: "tl-an-ctrl" }, play, spd, time);
      const hint = el("div", { className: "tl-hint" });
      c.append(el("div", { className: "tl-an-top" }, up, down, title), stage, controls, track, facts, hint);
      const fact = (k, v) => facts.append(el("div", {}, el("span", { textContent: k }), el("b", { textContent: v })));

      animRender = () => {
        const t = byId(S.current);
        if (!t) return;
        m = tm(t);
        const { ground = {} } = t;
        const gm = groundTiming(t, Math.round(S.groundSeconds * FPS));
        const onGround = !!gm;
        title.replaceChildren(el("b", { textContent: t.n }), t.v ? el("span", { className: "tl-var", textContent: t.v }) : "");
        w.setTitle(onGround ? label(t) : "Анимация: " + t.n);
        track.replaceChildren();
        track.removeAttribute("title");
        facts.replaceChildren();
        stage.hidden = controls.hidden = onGround;
        track.hidden = false;
        hint.textContent = onGround
          ? groundScoreTip(t, gm)
          : "Пока макет: манекен оживёт, когда расшифруем ключевые кадры .ska. Анимации будут браться из файлов твоей копии игры (личная папка, на сервер не уходят).";
        if (onGround) {
          fact("Базовые очки", int(t.s));
          fact("Выбранное время", sec(gm.total));
          groundTrack(track, t, gm, Math.max(gm.total, ...Object.values(ground.events || {})));
          for (const [key, frame] of Object.entries(ground.events || {})) fact(GROUND_EVENT[key], `${fr(frame)} кадр`);
          fact("После очков", gm.afterScore == null ? "неизв." : `${fr(gm.afterScore)} кадр`);
          fact("Очки/с", int(ptsPerSec(t, gm)));
          fact("Рейтинг", fmtRating(rate(t, gm)));
          if (ground.tap) fact("Ввод Grind Tap", ground.tap.map(dir => `${DIRECTION[dir] ?? dir}, △, △`).join(" / "));
          if (ground.tweak?.length) fact("GrindTweak", ground.tweak.map(fr).join(" / "));
          if (ground.friction != null) fact("Friction", fr(ground.friction));
          return;
        }
        if (!m) { facts.append(el("div", { className: "tl-muted", textContent: "Тайминг не определён" })); return; }
        const seg = (from, len, cls) => track.append(el("div", { className: "tl-seg " + cls,
          style: `left:${from / m.total * 100}%;width:${Math.max(len, 0) / m.total * 100}%` }));
        if (m.intro) seg(0, m.intro, "intro");
        seg(m.intro || 0, m.cancel - (m.intro || 0), "lock");
        seg(m.cancel, m.total - m.cancel, "tail");
        track.append(head);
        fact("Очки", int(t.s));
        fact("Неотменяемо", `${fr(m.cancel)} кадр · ${sec(m.cancel)}`);
        fact("Хвост", `${fr(m.total - m.cancel)} кадр`);
        fact("Вся анимация", `${fr(m.total)} кадр · ${sec(m.total)}`);
        fact("Очки/с", int(ptsPerSec(t, m)));
        fact("Рейтинг", fmtRating(rate(t, m)));
        t0 = performance.now();
      };
      const loop = now => {
        raf = requestAnimationFrame(loop);
        if (!m) return;
        if (playing) pos = ((now - t0) / 1000 * FPS * speed) % (m.total + 20);   // 20 кадров паузы в конце
        const f = Math.min(pos, m.total);
        head.style.left = f / m.total * 100 + "%";
        const phase = f < (m.intro || 0) ? "вступление" : f < m.cancel ? "неотменяемо" : f < m.total ? "хвост — жми следующий трик" : "конец";
        time.textContent = `${fr(f)} / ${fr(m.total)} кадр · ${phase}`;
        stage.dataset.phase = f < m.cancel ? "lock" : f < m.total ? "tail" : "end";
        stage.style.setProperty("--p", (f / m.total).toFixed(3));
      };
      w.onKey = stepKey;
      w.onClose = () => { cancelAnimationFrame(raf); animWin = null; animRender = null; };
      animRender();
      raf = requestAnimationFrame(loop);
    } });
  placeBeside(animWin);
}

// условный манекен: доска крутится по прогрессу трика (--p), фигура статична
const MANNEQUIN = `
<svg viewBox="0 0 200 200" class="tl-dummy" aria-hidden="true">
  <g class="body" fill="none" stroke="currentColor" stroke-width="7" stroke-linecap="round">
    <circle cx="100" cy="40" r="13" fill="currentColor" stroke="none"/>
    <path d="M100 56 L100 104 M100 66 L76 92 M100 66 L124 88 M100 104 L84 140 M100 104 L118 140"/>
  </g>
  <g class="board"><rect x="62" y="146" width="76" height="9" rx="4.5"/></g>
</svg>`;

/* ================= окно «Сет» ================= */
function openSet() {
  if (setWin?.node.isConnected) { WM.focus(setWin); return; }
  setWin = WM.open({ title: "Сет", icon: "🧩", width: 560, height: 620, key: "thawlab-set",
    render(c, w) {
      c.classList.add("tl", "tl-set");
      setBody = c;
      const accept = e => e.dataTransfer.types.includes(DRAG_TYPE);
      c.addEventListener("dragover", e => { if (accept(e)) { e.preventDefault(); e.dataTransfer.dropEffect = "copy"; c.classList.add("drop"); } });
      c.addEventListener("dragleave", e => { if (!c.contains(e.relatedTarget)) c.classList.remove("drop"); });
      c.addEventListener("drop", e => {
        c.classList.remove("drop");
        if (!accept(e)) return;
        e.preventDefault();
        const t = byId(e.dataTransfer.getData(DRAG_TYPE));
        if (!t) return;
        const tab = e.target.closest?.("[data-settab]")?.dataset.settab || S.setTab;
        if (tab === "combo") { S.combo.push(t.id); save("combo", S.combo); refresh(); return; }
        addToArsenal(t, tab);
      });
      w.onClose = () => { setWin = null; setBody = null; };
      renderSet();
    } });
  placeBeside(setWin);
}

function addToArsenal(t, wanted) {
  const slot = slotOf(t);
  if (!slot) return notify("Мэнюалы и прочее в сет пока не входят");
  if (!tm(t)) return notify("У этого трика тайминг не определён");
  if (S.arsenal[slot].includes(t.id)) return notify(`«${t.n}» уже в «${SLOT_NAME[slot]}»`);
  S.arsenal[slot].push(t.id);
  save("arsenal", S.arsenal);
  if (wanted && wanted !== slot) notify(`«${t.n}» — это ${SLOT_NAME[slot].toLowerCase()}: положил туда`);
  else notify(`+ ${t.n} → ${SLOT_NAME[slot]}`, 900);
  if (setWin?.node.isConnected) S.setTab = slot;
  refresh();
}
function dropFromArsenal(id) {
  for (const k of Object.keys(S.arsenal)) S.arsenal[k] = S.arsenal[k].filter(x => x !== id);
  save("arsenal", S.arsenal);
  refresh();
}

function renderSet() {
  const c = setBody;
  const tabs = el("div", { className: "tl-tabs pad" }, ...SET_TABS.map(([k, name]) => {
    const n = k === "combo" ? S.combo.length : S.arsenal[k].length;
    const b = el("button", { className: "tl-tab" + (S.setTab === k ? " on" : ""), textContent: `${name} ${n || ""}`.trim() });
    b.dataset.settab = k;
    b.onclick = () => { S.setTab = k; save("setTab", k); renderSet(); };
    return b;
  }));
  const inner = el("div", { className: "tl-body" }, S.setTab === "combo" ? renderCombo() : renderSlot(S.setTab));
  c.replaceChildren(el("div", { className: "tl-head" }, tabs), inner);
}

function renderSlot(slot) {
  const wrap = el("div", { className: "tl-pane" });
  const list = S.arsenal[slot].map(byId).filter(Boolean)
    .map(t => ({ t, m: tm(t) })).sort((a, b) => (rate(b.t, b.m) ?? -1e9) - (rate(a.t, a.m) ?? -1e9));
  wrap.append(el("div", { className: "tl-hint", textContent: "Перетащи строку трика из таблицы сюда (или на вкладку) — он ляжет в свою категорию. ⤵ — добавить в комбо." }));
  if (!list.length) wrap.append(el("div", { className: "tl-empty", textContent: `${SLOT_NAME[slot]}: пусто` }));
  else wrap.append(el("div", { className: "tl-tablewrap" }, el("table", { className: "tl-table" },
    el("thead", {}, el("tr", {}, ...["Трик", "Очки", "Время", "Неотм.", "Рейтинг", ""].map(h => el("th", { textContent: h })))),
    el("tbody", {}, ...list.map(({ t, m }) => {
      const toCombo = el("button", { className: "tl-mini", textContent: "⤵", title: "В комбо" });
      toCombo.onclick = () => { S.combo.push(t.id); save("combo", S.combo); notify(`В комбо: ${S.combo.length}`, 800); refresh(); };
      const rm = el("button", { className: "tl-mini", textContent: "✕", title: "Убрать из сета" });
      rm.onclick = () => dropFromArsenal(t.id);
      const r = el("tr", { className: S.current === t.id ? "cur" : "" },
        el("td", { textContent: label(t) }), el("td", { className: "num", textContent: int(t.s) }),
        el("td", { className: "bar" }, miniBar(m)), el("td", { className: "num", textContent: fr(m?.cancel) }),
        el("td", { className: "num strong", textContent: fmtRating(rate(t, m)) }),
        el("td", { className: "tl-acts" }, toCombo, rm));
      r.onclick = e => { if (!e.target.closest("button")) openAnim(t.id); };
      return r;
    })))));
  return wrap;
}

function renderCombo() {
  const wrap = el("div", { className: "tl-pane" });
  const list = S.combo.map(byId).filter(Boolean);
  const sc = comboScore(list, S.repeat);
  const frames = comboFrames(list, S.stat, S.sos);
  const save2 = () => { save("combo", S.combo); refresh(); };

  const rows = sc.parts.map(({ t, pct, pts }, i) => {
    const m = tm(t), last = i === list.length - 1;
    const mv = d => () => { const j = i + d; if (j < 0 || j >= S.combo.length) return; [S.combo[i], S.combo[j]] = [S.combo[j], S.combo[i]]; save2(); };
    return el("tr", {},
      el("td", { className: "num tl-muted", textContent: i + 1 }), el("td", { textContent: label(t) }),
      el("td", { className: "num" + (pct < 100 ? " warn" : ""), textContent: pct + "%" }),
      el("td", { className: "num", textContent: int(pts) }),
      el("td", { className: "num", textContent: m ? fr(last ? m.total : m.cancel) : "—", title: last ? "Последний трик нужно докрутить целиком" : "" }),
      el("td", { className: "tl-acts" },
        el("button", { className: "tl-mini", textContent: "↑", onclick: mv(-1) }),
        el("button", { className: "tl-mini", textContent: "↓", onclick: mv(1) }),
        el("button", { className: "tl-mini", textContent: "✕", onclick: () => { S.combo.splice(i, 1); save2(); } })));
  });

  const budget = el("input", { type: "number", className: "tl-input small", min: 0.3, max: 10, step: 0.1, value: S.budget });
  budget.onchange = () => { S.budget = Math.max(0.3, +budget.value || 2.5); };
  const chk = (key, text) => {
    const i = el("input", { type: "checkbox", checked: S[key] });
    i.onchange = () => { S[key] = i.checked; };
    return el("label", { className: "tl-check" }, i, el("span", { textContent: text }));
  };
  const pick = el("button", { className: "tl-btn primary", textContent: "✨ Подобрать" });
  pick.onclick = () => {
    const ar = new Set([...S.arsenal.flip, ...S.arsenal.grab, ...S.arsenal.special]);
    const useAr = S.fromArsenal && ar.size > 0;
    const pool = data.tricks.filter(t => useAr ? ar.has(t.id)
      : !t.h && (t.c === "flip" || (S.autoGrabs && t.c === "grab")) && (S.autoSpecials || !t.sp));
    const res = autoPick(pool, S.budget * FPS, S.stat, S.sos, S.repeat);
    if (!res.length) return notify("Ничего не влезает в это время");
    S.combo = res.map(t => t.id); save2();
  };
  const rep = el("input", { type: "text", className: "tl-input", value: S.repeat.join(", "), title: "Доля очков за 1-й, 2-й, 3-й… повтор одного трика в комбо" });
  rep.onchange = () => {
    const v = rep.value.split(/[,;\s]+/).map(Number).filter(x => x >= 0 && x <= 100);
    if (v.length) { S.repeat = v; save("repeat", v); refresh(); }
  };
  const clear = el("button", { className: "tl-btn", textContent: "Очистить" });
  clear.onclick = () => { S.combo = []; save2(); };
  const exp = el("button", { className: "tl-btn", textContent: "⬇ Отчёт .md" });
  exp.onclick = () => exportReport(list, sc, frames);
  exp.disabled = !list.length;

  const card = (k, v, big) => el("div", { className: "tl-stat-card" + (big ? " big" : "") }, el("span", { textContent: k }), el("b", { textContent: v }));
  wrap.append(
    el("div", { className: "tl-bar" }, el("span", { textContent: "Время в воздухе" }), budget, el("span", { textContent: "с" }), pick),
    el("div", { className: "tl-bar" }, chk("fromArsenal", "только из сета"), chk("autoGrabs", "грэбы"), chk("autoSpecials", "спешлы")),
    el("div", { className: "tl-bar" }, el("span", { textContent: "Повторы, %" }), rep,
      el("span", { className: "tl-muted", textContent: "предположение" })),
    el("div", { className: "tl-totals" },
      card("Множитель", "×" + sc.mult), card("Сумма", int(sc.base)), card("Итого", int(sc.total), true),
      card("Время", list.length ? sec(frames) : "—"), card("Очки/с", frames ? int(sc.total / (frames / FPS)) : "—")),
    list.length
      ? el("div", { className: "tl-tablewrap" }, el("table", { className: "tl-table" },
          el("thead", {}, el("tr", {}, ...["#", "Трик", "Повтор", "Даёт", "Кадров", ""].map(h => el("th", { textContent: h })))),
          el("tbody", {}, ...rows)))
      : el("div", { className: "tl-empty", textContent: "Комбо пусто: ⤵ из вкладок сета, перетаскивание сюда или «Подобрать»." }),
    el("div", { className: "tl-bar" }, clear, exp),
    el("div", { className: "tl-hint", textContent: "Подбор жадный: каждый раз берёт трик с наибольшим приростом итоговых очков на кадр. Множитель = число триков; вращения, гэпы и бонусы за баланс пока не учитываются." }));
  return wrap;
}

function exportReport(list, sc, frames) {
  const lines = [
    "# THAW Lab — комбо", "",
    `Стат флипов: ×${Number(S.stat).toFixed(2)}${S.sos ? "" : " (на спешлы не действует)"} · повторы: ${S.repeat.join("/")} % · рейтинг: \`${S.formula}\``, "",
    "| # | Трик | Очки | Повтор | Даёт | Кадров |", "|---|---|---|---|---|---|",
    ...sc.parts.map(({ t, pct, pts }, i) => {
      const m = tm(t);
      return `| ${i + 1} | ${label(t)} | ${t.s} | ${pct}% | ${Math.round(pts)} | ${m ? fr(i === list.length - 1 ? m.total : m.cancel) : "—"} |`;
    }), "",
    `**Итого:** ${int(sc.base)} × ${sc.mult} = **${int(sc.total)}** за ${fr(frames)} кадр (${sec(frames)}), ${frames ? int(sc.total / (frames / FPS)) : 0} очк/с`, "",
    "## Сет", "",
    ...Object.entries(SLOT_NAME).map(([k, n]) => `- **${n}:** ${S.arsenal[k].map(byId).filter(Boolean).map(label).join(", ") || "—"}`), "",
    `Данные: ${data.meta.source}, сборка ${data.meta.built}.`, "",
  ];
  const blob = new Blob([lines.join("\n")], { type: "text/markdown;charset=utf-8" });
  const a = el("a", { href: URL.createObjectURL(blob), download: "thaw-combo.md" });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

/* ---------- 📖 гайд (своя разметка) ---------- */
const GUIDE = `
<h2>Что это</h2>
<p>База таймингов триков <b>Tony Hawk's American Wasteland</b> с модом <b>reTHAWed</b> — для тех, кто ставит длинные комбо.
Для каждого трика: сколько кадров его нельзя прервать, сколько анимации отменяется следующим триком и сколько очков он даёт.
Цифры вытащены из скриптов и анимаций самой игры, часть проверена замерами по видео.</p>

<h2>Как работают тайминги</h2>
<p>Скрипт флипа (<code>fliptrick</code>) делает по шагам:</p>
<pre>Skater_PlayAnim  от начала до endpos | конца,
                 speed = min(speed × стат флипов, MaxSpeed | 1.3)
wait 15 frames                       ← жёсткий минимум (или своё значение трика)
[HoldFrame: держим кадр, пока зажата кнопка]
Skater_WaitAnim framesfromend = Trickslack   (у трика нет своего — 10)
bailoff → canspin → DoNextTrick      ← здесь стартует забуферизованный следующий трик
WaitAnimWhilstChecking               ← хвост анимации, который этим и отменяется</pre>
<ul>
<li><b>Неотменяемая часть</b> = max(15 кадров, (длина анимации − Trickslack) / скорость).</li>
<li><b>Хвост</b> — последние Trickslack кадров анимации; реальное время ≈ Trickslack / скорость.</li>
<li><b>Буфер:</b> нажатия во время трика встают в очередь, <code>DoNextTrick</code> достаёт их в момент разрешения.
Окно двойного нажатия для extra-триков — 14 кадров у флипов, 15 у грэбов.</li>
<li><b>Скорость</b> умножается на стат флипов скейтера и упирается в потолок 1,3 (или в MaxSpeed трика).
При полных статах базовые флипы идут на потолке — поэтому ползунок «Стат флипов» в шапке.</li>
<li><b>Вступление.</b> У некоторых спешлов (например, C-Flip) сначала целиком играется отдельная анимация — всё это время тоже неотменяемо.</li>
<li><b>Две анимации.</b> Трики вида «X to Y» после ожидания запускают вторую анимацию; Trickslack считается от её конца.</li>
<li><b>Вход.</b> Новый трик 0,2 с (12 кадров) плавно смешивается со старым. Игра уже приняла трик, а глаз видит границу позже —
не путай это с таймингом при замерах.</li>
</ul>
<p><b>Грэбы</b> (<code>grabtrick</code>): анимацию нельзя бросить раньше 60% (WaitPercent; с ForceInit — до конца),
дальше грэб держится, пока зажата кнопка, и копит очки. Стат флипов на грэбы не влияет, вход — 0,3 с.</p>

<h2>Мэнюалы и грайнды</h2>
<p>Поле «Наземный трюк, с» задаёт время от входа до выхода. По умолчанию это одна секунда. Очки/с и рейтинг считаются по базовым очкам за это время.
Зелёные отметки показывают события QB-скрипта. Колонки «До очков» и «После очков» показывают время относительно события показа очков.
Самое раннее олли и формула очков за удержание ещё неизвестны.</p>
<ul>
<li><b>Manual и Nose Manual:</b> обычная ветка ждёт 13 кадров перед проверкой очереди мэнюалов и показом очков.
Для Hot Rod в стандартной ветке ожидание до показа очков составляет 25 кадров. Скрипт применяет параметр трения раньше, если это разрешено режимом.
Для вариантов с <code>ExtraWaitPercent</code> известен момент перед проверкой анимации. Для <code>ManualLink</code> выводим ожидания до <code>Display</code>.</li>
<li><b>Грайнды:</b> на обычном входе <code>GrindRelease</code> подключается после 15 кадров ожидания, затем скрипт ждёт ещё кадр до показа очков.
Для Grind Tap базу обычно заменяют на 400, для спешл-грайнда — на 1 250. Выбор варианта зависит от входа на рейл.</li>
<li><b>Grind Tap:</b> с включённой способностью <code>extragrind</code> на FS 50-50 можно проверить переход в FS Salad по →, △, △.
<code>GrindRelease</code> на этой шкале относится к отдельному переходу с рейла.</li>
<li><b>Шаффл:</b> ранняя ветка выхода с рейла проверяет повторный вход в течение 15 кадров. При выполнении условий игра даёт бонус +100.</li>
</ul>

<h2>Рейтинг</h2>
<p>Итог комбо = <b>сумма очков × множитель</b>, а множитель растёт на 1 с каждым триком. Поэтому трик, вставленный в комбо,
где уже множитель N и сумма B, добавляет к итогу <code>s·(N+1) + B</code>: свои очки, умноженные на новый множитель,
плюс <b>всё уже набранное ещё раз</b> — и это второе слагаемое одинаково у любого трика.</p>
<p>Отсюда рейтинг по умолчанию — <b>«Вклад в комбо»</b>: этот прирост, делённый на неотменяемое время. Пример при N = 10, B = 20 000:
The McTwist 900 (10 000 очк, 54,6 кадра) даёт ≈143 тыс. в секунду, Old School Kickflip (2 200 очк, 15 кадров) — ≈177 тыс.:
за время одного МакТвиста влезает 3,6 кикфлипа, и каждый поднимает множитель. В начале комбо (N и B маленькие) выигрывают
трики с большими очками в секунду — подставь свои N и B в «⚙ Рейтинг». Повторы одного трика режут его очки, это учитывает сборщик комбо.</p>
<h2>Проверено в игре</h2>
<table class="tl-table small">
<tr><th>Замер</th><th>Модель</th><th>Видео</th><th>Итог</th></tr>
<tr><td>Heelflip ×N, полные статы</td><td>18,5 кадра между триками</td><td>~18</td><td>✅ сходится</td></tr>
<tr><td>C-Flip → флип</td><td>43 неотм., 66 всего</td><td>~49, 66–68</td><td>✅ с учётом входа</td></tr>
<tr><td>The 900 (TH4) → флип</td><td>61 (стат на спешлы) / 66 (без)</td><td>66</td><td>❓ похоже, стат на спешлы не действует</td></tr>
</table>

<h2>Трики, которые ценны не очками</h2>
<ul>
<li><b>Hot Rod</b> — спешл-мэнюал, который разгоняет скейтера. Скорость — главный ресурс длинного комбо, держи его в арсенале обязательно.</li>
<li><b>Jango Jump Jet</b> — спешл-грэб: скейтер подлетает на ранце. Больше воздуха — больше триков, а acid drop с высоты даёт больше скорости.</li>
</ul>

<h2>Советы по уровню</h2>
<ul>
<li>В комбо нужно постоянно двигаться: быть в воздухе, держать скорость, связывать рейлы. Без рейлов игра рано или поздно сильно тормозит скейтера.</li>
<li><b>Wallride</b> даёт высоту и не имеет полоски баланса — пользуйся им как можно чаще.</li>
<li>Как можно больше времени проводи <b>в воздухе</b>.</li>
<li>Если берёшь рейл — выбирай такой, где можно <b>шаффлить</b>: почти не теряешь баланс.</li>
<li><b>Bert slide</b> вместо мэнюала: без полоски баланса, но сильно тормозит.</li>
<li><b>Бонки</b> по столбикам — набрать высоту.</li>
<li>Встань с доски в воздухе, чтобы <b>скорректировать траекторию</b>, если не дотягиваешь до рейла.</li>
<li>Строй маршрут без потери скорости и через <b>ускорялки</b> и всё, что подбрасывает вверх.</li>
</ul>

<h2>Открытые вопросы</h2>
<ul>
<li>Действует ли стат флипов на спешлы (The 900).</li>
<li>Сколько очков трик теряет при повторе в комбо — сейчас стоит предположение 100/75/50/25/10%.</li>
<li>Когда у грэба срабатывает Trickslack (условие в скрипте пока не расшифровано).</li>
<li>Тайминг олли и смены наземного трика, очки за удержание и влияние шаффла на баланс.</li>
<li>Лип-трики, вращения и бонусы — ещё не разобраны.</li>
</ul>

<h2>Откуда данные</h2>
<p>reTHAWed 4.4: распакованы архивы, декодированы QB-скрипты, найдены длительности анимаций.
Здесь лежат только числа — никаких файлов игры. Инструменты для самостоятельной проверки будут опубликованы.</p>`;

function renderGuide() {
  const g = el("div", { className: "tl-pane tl-guide" });
  g.innerHTML = GUIDE;   // своя разметка, без пользовательского текста
  return g;
}
