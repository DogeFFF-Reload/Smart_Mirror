// 镜子的主流程：待机 → 唤醒 → 看推荐 / 换一套 → 确认 → 缺口推荐。
//
// 所有操作都做成 mirror.xxx() 函数：键盘调用它们，阶段 4 的手势也调用同一批函数，
// 这样手势和键盘的效果完全一样，手势出问题时键盘永远能兜底。

import { api } from "./api.js";
import { camera } from "./camera.js";
import * as ui from "./ui.js";

const SLEEP_AFTER_MS = 120 * 1000;   // 两分钟没人操作，回到待机

const S = {
  awake: false,
  view: "outfit",          // outfit 推荐卡 / gap 缺口卡 / loading / error
  state: null,             // /api/state
  rec: null,               // /api/recommend
  recError: null,
  outfitIndex: 0,
  gapIndex: 0,
  confirmedIndex: null,    // 今天确认了第几套
  wearlog: [],
  justAddedDate: null,     // 刚写入的那天，穿着记录条上做一个弹出动画
  lastAction: Date.now(),
  lastGesture: "—",
  clockBase: null,         // 演示场景的时钟：从场景时间（如 07:30）开始走
};

// ---------- 时钟 ----------
// 演示场景（天气 demo 模式）显示场景里写的时间，从那一刻开始走，配合「早上 7:30」的演示剧本；
// 真实天气模式显示真实时间。
function now() {
  if (!S.clockBase) return new Date();
  return new Date(S.clockBase.scenarioStart.getTime() + (Date.now() - S.clockBase.realStart));
}

function resetClock() {
  const t = S.state?.scenario?.time;
  if (S.state?.mode?.weather !== "live" && /^\d{1,2}:\d{2}$/.test(t || "")) {
    const [hh, mm] = t.split(":").map(Number);
    const d = new Date();
    d.setHours(hh, mm, 0, 0);
    S.clockBase = { scenarioStart: d, realStart: Date.now() };
  } else {
    S.clockBase = null;
  }
  ui.renderClock(now());
}

// ---------- 数据加载 ----------
async function loadState() {
  S.state = await api.state();
  resetClock();
  ui.renderBadge(S.state, S.rec);
}

async function loadWearlog() {
  S.wearlog = (await api.wearlog()).entries || [];
}

async function loadRecommend({ force = false } = {}) {
  S.rec = null;
  S.recError = null;
  S.outfitIndex = 0;
  S.gapIndex = 0;
  S.confirmedIndex = null;
  S.view = "loading";
  render(0);
  try {
    S.rec = force ? await api.refresh() : await api.recommend();
    preloadImages();
    // 后端调用大模型失败时会把错误写进 state，刷新一下徽标
    S.state = await api.state();
    ui.renderBadge(S.state, S.rec);
  } catch (err) {
    S.recError = err.message;
  }
  S.view = S.recError ? "error" : "outfit";
  render(0);
}

function preloadImages() {
  const paths = [];
  for (const o of S.rec?.outfits || []) {
    for (const id of o.items) paths.push(ui.itemById(id)?.image);
  }
  for (const g of S.rec?.gaps || []) {
    paths.push(g.product?.image);
    for (const id of g.matches || []) paths.push(ui.itemById(id)?.image);
  }
  ui.preload(paths);
}

// ---------- 画面 ----------
function currentView() {
  if (S.view === "loading") return ui.loadingView();
  if (S.view === "error") return ui.errorView(`推荐没算出来：${S.recError}`);
  const outfits = S.rec?.outfits || [];
  const gaps = S.rec?.gaps || [];
  if (S.view === "gap") {
    return gaps.length ? ui.gapView(gaps[S.gapIndex], S.gapIndex, gaps.length) : ui.noGapView();
  }
  if (!outfits.length) return ui.errorView("衣柜里凑不出一套，检查一下 data/wardrobe.json");
  return ui.outfitView(outfits[S.outfitIndex], S.outfitIndex, outfits.length, {
    confirmed: S.confirmedIndex === S.outfitIndex,
    temp: S.state?.weather?.temp,
  });
}

function render(dir = 0) {
  ui.swapView(currentView(), dir);
  renderDebug();
}

function renderInfo() {
  if (!S.state) return;
  ui.renderInfo(S.state, S.wearlog, S.justAddedDate);
  ui.renderClock(now());
}

function renderDebug() {
  const outfit = S.rec?.outfits?.[S.outfitIndex];
  const mode = S.state?.mode || {};
  const ctx = S.rec?.context || {};
  ui.renderDebug({
    "场景": S.state ? `${S.state.scenario.name}（${S.state.scenario_index + 1}/${S.state.scenario_count}）` : "—",
    "天气来源": { demo: "演示场景", live: "Open-Meteo 真实天气", "demo-fallback": "真实天气获取失败，用演示场景" }[mode.weather] || mode.weather,
    "大模型": mode.llm === "live" ? `已配置 ${mode.llm_model}` : "未配置 key（演示模式）",
    "推荐来源": { llm: "大模型实时挑选", cache: "大模型缓存回放", rules: "规则排名 + 模板理由" }[S.rec?.source] || S.rec?.source || "—",
    "当前这套理由": outfit ? (outfit.reason_source === "llm" ? "大模型" : "模板") : "—",
    "规则参数": S.rec ? `${ctx.temp}°C · 下雨 ${ctx.rain ? "是" : "否"} · 保暖目标 ${ctx.warmth_target} · 正式≥${ctx.min_formality} · 候选 ${ctx.candidate_count} 套` : "—",
    "缺口": S.rec ? (S.rec.gaps.map((g) => g.need).join("、") || "无") : "—",
    "模型错误": mode.llm_error || "无",
    "推荐错误": S.recError || "无",
    "摄像头": camera.status,
    "手势识别": gestureInfo(),
    "最近手势/按键": S.lastGesture,
    "画面": `${innerWidth}×${innerHeight} ${innerWidth >= innerHeight ? "横屏" : "竖屏"}`,
  });
}

// ---------- 对外的操作（键盘 / 手势共用） ----------
export const mirror = {
  // 有任何操作都调用，用来计算多久没人用
  touch(label) {
    S.lastAction = Date.now();
    if (label) {
      S.lastGesture = label;
      ui.setGesture(label);
    }
  },

  wake() {
    if (S.awake) return;
    S.awake = true;
    document.body.classList.remove("is-idle");
    ui.setWakeProgress(0);
    renderInfo();
    if (S.rec || S.view === "loading") render(0);
  },

  sleep() {
    if (!S.awake) return;
    S.awake = false;
    document.body.classList.add("is-idle");
    // 下次唤醒从第一套开始看
    if (S.rec) {
      S.view = "outfit";
      S.outfitIndex = 0;
    }
  },

  // dir 只影响动画方向：1 = 卡片往左滑走，-1 = 往右滑走。挥手时跟着手的方向
  next(dir = 1) { step(1, dir); },
  prev() { step(-1, -1); },

  isAwake() { return S.awake; },

  // 「确认」键（Enter / 👍）：待机时唤醒；在缺口卡上返回推荐；在推荐卡上记为今天的穿搭
  primary() {
    if (!S.awake) return mirror.wake();
    if (!mirror.back()) mirror.confirm();
  },

  async confirm() {
    if (!S.awake || S.view !== "outfit" || !S.rec) return;
    const outfit = S.rec.outfits[S.outfitIndex];
    try {
      const res = await api.confirm(outfit.items, "confirm");
      S.wearlog = res.entries || S.wearlog;
      S.confirmedIndex = S.outfitIndex;
      S.justAddedDate = res.entry?.date || null;
      renderInfo();
      S.justAddedDate = null;
      ui.toast("✓ 已记录今天的穿搭", "ok");
    } catch (err) {
      ui.toast(`记录失败：${err.message}`);
      return;
    }
    // 稍等一下再弹出缺口推荐，让用户先看到「已记录」
    setTimeout(() => {
      if (!S.awake || S.view !== "outfit") return;
      S.view = "gap";
      S.gapIndex = 0;
      render(1);
    }, 900);
  },

  // 从缺口卡回到推荐卡
  back() {
    if (S.view !== "gap") return false;
    S.view = "outfit";
    render(-1);
    return true;
  },

  async switchScenario() {
    if (!S.state) return;
    const res = await api.setScenario(S.state.scenario_index + 1);
    S.state = res;
    resetClock();
    ui.renderBadge(S.state, null);
    ui.toast(`示例场景：${res.scenario.name}`);
    S.view = "loading";
    renderInfo();
    await loadRecommend();
    renderInfo();
  },

  toggleDebug() {
    const el = document.getElementById("debug");
    el.hidden = !el.hidden;
    renderDebug();
  },

  recognize() {
    // 阶段 5：截一帧 → /api/recognize → 「今天穿的是这几件吗？」
    ui.toast("「穿过即录入」还在开发中（阶段 5）");
  },
};
window.mirror = mirror;   // 方便在浏览器控制台里调试：mirror.next()

function step(delta, animDir = delta) {
  if (!S.awake || !S.rec) return;
  if (S.view === "outfit") {
    const n = S.rec.outfits.length;
    if (n < 2) return;
    S.outfitIndex = (S.outfitIndex + delta + n) % n;
    render(animDir);
  } else if (S.view === "gap") {
    const n = S.rec.gaps.length;
    if (n < 2) return;
    S.gapIndex = (S.gapIndex + delta + n) % n;
    render(animDir);
  }
}

// ---------- 键盘备用操作 ----------
const KEY_LABEL = {
  " ": "⌨ 空格 · 唤醒", ArrowRight: "⌨ → 下一套", ArrowLeft: "⌨ ← 上一套",
  Enter: "⌨ Enter 确认", Escape: "⌨ Esc", s: "⌨ S 切场景", d: "⌨ D 调试面板",
  r: "⌨ R 识别穿搭", f: "⌨ F 全屏",
};

document.addEventListener("keydown", (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey) return;   // 不拦截浏览器快捷键（如 Ctrl+R 刷新）
  const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  const handled = {
    " ": () => mirror.wake(),
    ArrowRight: () => (S.awake ? mirror.next() : mirror.wake()),
    ArrowLeft: () => (S.awake ? mirror.prev() : mirror.wake()),
    Enter: () => mirror.primary(),
    Escape: () => { if (!mirror.back()) mirror.sleep(); },
    s: () => mirror.switchScenario(),
    d: () => mirror.toggleDebug(),
    r: () => mirror.recognize(),
    f: () => toggleFullscreen(),
  }[key];
  if (!handled) return;
  e.preventDefault();
  mirror.touch(KEY_LABEL[key]);
  handled();
});

function toggleFullscreen() {
  if (document.fullscreenElement) document.exitFullscreen();
  else document.documentElement.requestFullscreen().catch(() => {});
}

// ---------- 定时任务 ----------
setInterval(() => {
  ui.renderClock(now());
  if (S.awake && Date.now() - S.lastAction > SLEEP_AFTER_MS) mirror.sleep();
  renderDebug();   // 调试面板里的手势帧率每秒刷新（面板关着时什么都不做）
}, 1000);

// 旋转屏幕 / 改窗口大小时，调试面板里的分辨率跟着变
addEventListener("resize", () => renderDebug());

// ---------- 启动 ----------
// 手势识别的状态（显示在调试面板里）
let gestureState = null;
function gestureInfo() {
  if (!gestureState) return camera.ready ? "正在加载…" : "需要摄像头";
  const g = gestureState;
  return g.fps ? `${g.status} · ${g.fps} 帧/秒 · ${g.last}` : g.status;
}

// 摄像头打开后再加载手势识别。用 import() 动态加载：
// 万一 MediaPipe 文件缺失或电脑不支持，只是手势不可用，键盘操作完全不受影响
async function startGestureControl() {
  const ok = await camera.start();
  renderDebug();
  if (!ok) return;
  try {
    const mod = await import("./gestures.js");
    gestureState = mod.gestures;
    await mod.startGestures(camera.video, mirror, ui);
  } catch (err) {
    console.error(err);
    gestureState = { status: `手势模块加载失败：${err.message}（键盘照常可用）` };
  }
  renderDebug();
}

async function boot() {
  startGestureControl();
  try {
    const [wardrobe] = await Promise.all([api.wardrobe(), loadState(), loadWearlog()]);
    ui.initData(wardrobe.items, wardrobe.colors);
  } catch (err) {
    ui.toast(`连不上后端：${err.message}。请确认 python run.py 正在运行`, "", 8000);
    return;
  }
  renderInfo();
  // 待机时就开始算推荐（run.py 启动时后端也预算过一次），唤醒时通常已经好了
  await loadRecommend();
}

boot();
