// 界面绘制：只负责「把数据画出来」，不管流程。流程（按键、切换状态）在 app.js。
//
// 界面分四块（见 index.html）：#today 今天、#rail 穿搭栏、#caption 字幕、#wearlog 本周穿着。
// 推荐 / 缺口 / 加载中这些「视图」都返回 { rail, caption } 两部分，切换时一起换。
//
// 所有文字都用 textContent 写入（h() 函数里），不拼 HTML 字符串。
// 原因：理由是大模型写的，万一里面有 <script> 之类的字符，也只会当普通文字显示。

const CATEGORY_ORDER = ["outer", "top", "bottom", "shoes"];
const CATEGORY_NAME = { outer: "外套", top: "上衣", bottom: "裤子", shoes: "鞋" };
const TAG_ICON = { rain: "🌧", event: "🎓", casual: "☕", repeat: "🔁", temp: "🌡" };
const WEEKDAY = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];

let wardrobe = {};   // id → 衣服
let colors = {};     // 颜色名 → {hex, ...}

export function initData(items, colorTable) {
  wardrobe = Object.fromEntries(items.map((it) => [it.id, it]));
  colors = colorTable || {};
}

export function itemById(id) {
  return wardrobe[id];
}

// ---------- 小工具 ----------

// h("div", {class: "x"}, "文字", child, ...)：创建元素。children 里的字符串一律当纯文本
export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === null || v === undefined || v === false) continue;
    if (k === "class") el.className = v;
    else if (k === "style") el.style.cssText = v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const c of children.flat()) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

const $ = (sel) => document.querySelector(sel);

// 衣服按 外套 / 上衣 / 裤子 / 鞋 排序
function sortByCategory(ids) {
  const rank = (id) => CATEGORY_ORDER.indexOf(wardrobe[id]?.category ?? "");
  return [...ids].sort((a, b) => rank(a) - rank(b));
}

// 图片加载失败时，换成「衣服颜色的色块 + 名称」占位，不留破图标
function itemImage(item) {
  const img = h("img", { src: item.image, alt: item.name, draggable: "false" });
  img.addEventListener("error", () => {
    const ph = h("div", { class: "ph", style: `background:${colors[item.color]?.hex || "#bbb"}` }, item.name);
    img.replaceWith(ph);
  }, { once: true });
  return img;
}

function thumb(item) {
  return h("div", { class: "thumb" }, itemImage(item));
}

// 预加载图片：挥手换一套时图片已经在缓存里，不会一张张蹦出来
const preloaded = new Set();
export function preload(paths) {
  for (const p of paths) {
    if (!p || preloaded.has(p)) continue;
    preloaded.add(p);
    new Image().src = p;
  }
}

// ---------- 时钟 ----------

export function formatDate(d) {
  return `${d.getMonth() + 1}月${d.getDate()}日 ${WEEKDAY[d.getDay()]}`;
}

function greeting(d) {
  const hr = d.getHours();
  if (hr < 5) return "夜深了";
  if (hr < 11) return "早上好";
  if (hr < 13) return "中午好";
  if (hr < 18) return "下午好";
  return "晚上好";
}

export function renderClock(now) {
  const time = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
  document.querySelectorAll('[data-clock="time"]').forEach((el) => { el.textContent = time; });
  document.querySelectorAll('[data-clock="date"]').forEach((el) => { el.textContent = formatDate(now); });
  document.querySelectorAll('[data-clock="greet"]').forEach((el) => { el.textContent = greeting(now); });
}

// ---------- 今天：时间、天气、日程 ----------

const WEATHER_SVG = {
  sun: '<circle cx="24" cy="24" r="8"/><path d="M24 6v5M24 37v5M6 24h5M37 24h5M11.3 11.3l3.5 3.5M33.2 33.2l3.5 3.5M11.3 36.7l3.5-3.5M33.2 14.8l3.5-3.5"/>',
  cloud: '<path d="M14 34h21a8 8 0 0 0 0-16 11 11 0 0 0-21 3 6.5 6.5 0 0 0 0 13z"/>',
  rain: '<path d="M14 28h21a8 8 0 0 0 0-16 11 11 0 0 0-21 3 6.5 6.5 0 0 0 0 13z"/><path d="M17 33l-2 6M25 33l-2 6M33 33l-2 6"/>',
  snow: '<path d="M14 28h21a8 8 0 0 0 0-16 11 11 0 0 0-21 3 6.5 6.5 0 0 0 0 13z"/><path d="M17 35v4M15 37h4M25 35v4M23 37h4M33 35v4M31 37h4"/>',
};

function weatherIcon(name) {
  // 图标是我们自己写死的 SVG 路径（不含外部数据），可以直接 innerHTML
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 48 48");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "2.2");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.innerHTML = WEATHER_SVG[name] || WEATHER_SVG.cloud;
  return svg;
}

export function renderInfo(state, wearEntries, justAddedDate) {
  const w = state.weather || {};
  const events = state.scenario?.schedule || [];
  $("#today").replaceChildren(
    h("div", { class: "today-head" },
      h("div", { class: "today-time", "data-clock": "time" }),
      h("div", { class: "today-greet", "data-clock": "greet" }),
    ),
    h("div", { class: "today-date", "data-clock": "date" }),
    h("div", { class: "today-weather" },
      weatherIcon(w.icon),
      h("div", { class: "temp" }, `${w.temp ?? "--"}°`),
      h("div", {},
        h("div", { class: "cond" }, `${w.city || ""} ${w.condition || ""}`.trim()),
        h("div", { class: "range" }, `${w.temp_low ?? "--"}° / ${w.temp_high ?? "--"}°`),
      ),
    ),
    events.length
      ? h("ul", { class: "today-events" }, events.map((e) => h("li", {},
          h("span", { class: "t" }, e.time),
          h("span", { class: "title" }, e.title),
          e.place ? h("span", { class: "place" }, e.place) : null,
        )))
      : h("ul", { class: "today-events" }, h("li", { class: "empty" }, "今天没有安排")),
  );
  renderWearlog(state.today, wearEntries, justAddedDate);
}

// ---------- 本周穿着 ----------

function renderWearlog(todayIso, entries, justAddedDate) {
  const byDate = Object.fromEntries((entries || []).map((e) => [e.date, e]));
  const today = todayIso ? new Date(`${todayIso}T00:00:00`) : new Date();
  const days = [];
  // 从 6 天前排到今天，今天在最右边
  for (let i = 6; i >= 0; i--) {
    const d = new Date(today);
    d.setDate(today.getDate() - i);
    const iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    const label = i === 0 ? "今天" : i === 1 ? "昨天" : WEEKDAY[d.getDay()];
    const entry = byDate[iso];
    const ids = entry ? sortByCategory(entry.items).filter((id) => wardrobe[id]).slice(0, 4) : [];
    days.push(h("div", { class: `day${i === 0 ? " today" : ""}${iso === justAddedDate ? " just-added" : ""}` },
      ids.length
        ? h("div", { class: "mini", title: ids.map((id) => wardrobe[id].name).join(" + ") },
            ids.map((id) => itemImage(wardrobe[id])))
        : h("div", { class: "mini empty" }, "—"),
      h("div", { class: "day-label" }, label),
    ));
  }
  $("#wearlog").replaceChildren(
    h("div", { class: "label" }, "本周穿着"),
    h("div", { class: "days" }, days),
  );
}

// ---------- 视图：推荐 ----------

function pager(index, total) {
  return h("div", { class: "pager" }, h("i", {}, "‹"), `${index + 1}/${total}`, h("i", {}, "›"));
}

export function outfitView(outfit, index, total, { confirmed, temp } = {}) {
  const ids = sortByCategory(outfit.items).filter((id) => wardrobe[id]);
  const rows = ids.map((id) => {
    const it = wardrobe[id];
    return h("li", { class: "item" },
      thumb(it),
      h("div", { class: "item-text" },
        h("div", { class: "item-name" }, it.name),
        h("div", { class: "item-cat" }, CATEGORY_NAME[it.category] || ""),
      ));
  });
  // 天热不需要外套时，第一行写明原因，而不是少一行让人疑惑
  if (!ids.some((id) => wardrobe[id].category === "outer")) {
    rows.unshift(h("li", { class: "item" },
      h("div", { class: "thumb none" }, "☀"),
      h("div", { class: "item-text" },
        h("div", { class: "item-name" }, "不用穿外套"),
        h("div", { class: "item-cat" }, temp != null ? `${temp}°C，穿上衣就够了` : "外套"),
      )));
  }
  const rail = [
    h("div", { class: "rail-head" },
      h("div", {},
        h("div", { class: "rail-title" }, index === 0 ? "今天穿这套" : "也可以这样穿"),
        confirmed
          ? h("div", { class: "rail-sub ok" }, "✓ 已记录为今天的穿搭")
          : h("div", { class: "rail-sub" }, "只从你的衣柜里搭配"),
      ),
      total > 1 ? pager(index, total) : null,
    ),
    h("ul", { class: "items" }, rows),
    h("div", { class: "rail-foot" },
      h("span", {}, "👋 挥手换一套 · 👍 就穿这套"),
      h("kbd", {}, "← → 换一套 · Enter 确认"),
    ),
  ];
  const caption = [
    h("div", { class: "tags" }, (outfit.tags || []).map((t) =>
      h("span", { class: "tag" }, h("span", {}, TAG_ICON[t.icon] || "•"), t.text))),
    h("div", { class: "say" }, outfit.reason,
      outfit.reason_source === "llm" ? h("span", { class: "ai", title: "这句理由由大模型生成" }, "AI") : null),
  ];
  return { rail, caption };
}

// ---------- 视图：缺口推荐 ----------

export function gapView(gap, index, total) {
  const p = gap.product;
  const matchIds = sortByCategory(gap.matches || []).filter((id) => wardrobe[id]);
  const rail = [
    h("div", { class: "rail-head" },
      h("div", {},
        h("span", { class: "chip amber" }, "衣柜缺口"), " ",
        h("span", { class: "chip plain" }, "示例商品"),
      ),
      total > 1 ? pager(index, total) : null,
    ),
    h("div", { class: "gap-layout" },
      h("div", { class: "product" },
        thumb(p),
        h("div", {},
          h("div", { class: "product-name" }, p.name),
          h("div", { class: "product-price" }, `¥${p.price}`),
          h("div", { class: "product-shop" }, p.shop || ""),
        ),
      ),
      h("div", { class: "qr" },
        qrBox(p.link),
        h("div", { class: "qr-text" }, "手机扫码", h("br"), "去淘宝看同款"),
      ),
    ),
    h("div", {},
      h("div", { class: "matches-title" }, "买了能搭配你的这 ", h("b", {}, String(matchIds.length)), " 件"),
      h("div", { class: "matches" }, matchIds.map((id) => itemImage(wardrobe[id]))),
    ),
    h("div", { class: "rail-foot" },
      h("span", {}, "商品为示例，非真实在售"),
      h("kbd", {}, total > 1 ? "← → 下一条 · Enter 返回" : "Enter 返回推荐"),
    ),
  ];
  const caption = [
    h("div", { class: "say warn" }, gap.headline),
    h("div", { class: "say-sub" }, `${gap.why}。${gap.detail}。`),
  ];
  return { rail, caption };
}

export function noGapView() {
  return {
    rail: [
      h("div", { class: "loading" },
        h("div", { class: "rail-title" }, "衣柜够用 👍"),
        h("div", { class: "rail-sub" }, "今天不用买新的"),
      ),
      h("div", { class: "rail-foot" }, h("kbd", {}, "Enter 返回推荐")),
    ],
    caption: [h("div", { class: "say" }, "今天的天气和日程，你现有的衣服都能搭好。")],
  };
}

export function loadingView(text = "正在为你搭配…") {
  return { rail: [h("div", { class: "loading" }, h("div", { class: "spinner" }), h("div", {}, text))], caption: [] };
}

export function errorView(text) {
  return {
    rail: [h("div", { class: "loading" }, h("div", {}, "😵"), h("div", {}, text), h("kbd", {}, "按 S 重试"))],
    caption: [],
  };
}

// 二维码：用 web/vendor/qrcode/qrcode.js（全局函数 qrcode）画成 SVG
function qrBox(url) {
  if (typeof window.qrcode !== "function" || !url) {
    return h("div", { class: "qr-box missing" }, "二维码库未加载");
  }
  const qr = window.qrcode(0, "M");   // 0 = 自动选尺寸；M = 中等纠错
  qr.addData(url);
  qr.make();
  const n = qr.getModuleCount();
  let d = "";
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (qr.isDark(r, c)) d += `M${c} ${r}h1v1h-1z`;
    }
  }
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", `0 0 ${n} ${n}`);
  svg.setAttribute("shape-rendering", "crispEdges");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", d);
  path.setAttribute("fill", "#111");
  svg.append(path);
  return h("div", { class: "qr-box", title: url }, svg);
}

// ---------- 切换动画 ----------

// 换穿搭栏和字幕的内容。dir = 1 往左滑走（下一套），-1 往右滑走（上一套），0 淡入淡出
export async function swapView(view, dir = 0) {
  const rail = $("#rail .rail-body");
  // 动画加在面板里面的一层上，而不是面板本身：面板本身的透明度用来做「待机时隐藏」，
  // 如果动画直接改面板的透明度，待机时加载完推荐，字幕会在待机画面上闪一下
  const caption = $("#caption .caption-body");
  [rail, caption].forEach((el) => el.getAnimations().forEach((a) => a.finish()));   // 连续快速按键时，先结束上一次动画
  const dx = dir * 50;
  const out = [];
  if (rail.childElementCount) {
    out.push(rail.animate(
      [{ transform: "none", opacity: 1 }, { transform: `translateX(${-dx}px)`, opacity: 0 }],
      { duration: 160, easing: "ease-in" },
    ).finished.catch(() => {}));
  }
  if (caption.childElementCount) {
    out.push(caption.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 160 }).finished.catch(() => {}));
  }
  // 最多等 250 毫秒：浏览器暂停渲染时（窗口最小化等）动画不会结束，不能让内容一直换不过来
  await Promise.race([Promise.all(out), new Promise((r) => setTimeout(r, 250))]);
  rail.replaceChildren(...view.rail);
  caption.replaceChildren(...view.caption);
  rail.animate(
    [{ transform: `translateX(${dx}px)`, opacity: 0 }, { transform: "none", opacity: 1 }],
    { duration: 260, easing: "cubic-bezier(.2,.8,.2,1)" },
  );
  caption.animate(
    [{ transform: "translateY(8px)", opacity: 0 }, { transform: "none", opacity: 1 }],
    { duration: 320, delay: 60, easing: "cubic-bezier(.2,.8,.2,1)", fill: "backwards" },
  );
}

// ---------- 浮层 ----------

let toastTimer = null;
export function toast(text, kind = "", ms = 2200) {
  const el = $("#toast");
  el.textContent = text;
  el.className = `show ${kind}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.className = ""; }, ms);
}

// 显示当前识别到的手势 / 刚触发的动作。ms = 0 表示一直显示，直到下次调用或 hideGesture()
let chipTimer = null;
export function setGesture(text, ms = 1200) {
  const el = $("#gesture-chip");
  el.textContent = text;
  el.classList.add("show");
  clearTimeout(chipTimer);
  if (ms) chipTimer = setTimeout(() => el.classList.remove("show"), ms);
}

export function hideGesture() {
  clearTimeout(chipTimer);
  $("#gesture-chip").classList.remove("show");
}

// 唤醒进度环：p 从 0 到 1
export function setWakeProgress(p) {
  document.querySelector(".wake-ring").style.setProperty("--wake", Math.max(0, Math.min(1, p)));
}

export function renderBadge(state, rec) {
  const mode = state?.mode || {};
  const parts = [];
  const llmFailed = mode.llm === "live" && rec && rec.source !== "llm" && mode.llm_error;
  if (mode.llm === "live" && !llmFailed) {
    parts.push(h("span", { class: "live" }, h("i", { class: "dot" }), `已连接 ${mode.llm_model}`));
  } else if (llmFailed) {
    parts.push(h("span", { class: "warn" }, h("i", { class: "dot" }), "模型暂时连不上 · 已切换演示模式"));
  } else {
    parts.push(h("span", {}, h("i", { class: "dot" }), "演示模式 · 示例数据"));
  }
  if (mode.weather === "live") {
    parts.push(h("span", {}, `真实天气 · ${state.weather?.city || ""}`));
  } else if (state?.scenario?.name) {
    parts.push(h("span", {}, `示例场景：${state.scenario.name}`));
  }
  $("#badge").replaceChildren(...parts);
}

export function renderDebug(info) {
  const el = $("#debug");
  if (el.hidden) return;
  const rows = Object.entries(info).map(([k, v]) => {
    const isErr = k.includes("错误") && v && v !== "无";
    return [h("dt", {}, k), h("dd", { class: isErr ? "err" : "" }, v ?? "—")];
  });
  el.replaceChildren(
    h("h3", {}, "调试面板（D 关闭）"),
    h("dl", {}, rows.flat()),
    h("div", { class: "keys" }, "空格 唤醒 · ←/→ 换一套 · Enter 确认 · S 切场景 · R 识别今天穿了什么 · F 全屏 · Esc 返回/待机"),
  );
}
