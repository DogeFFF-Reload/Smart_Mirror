// 界面绘制：只负责「把数据画出来」，不管流程。流程（按键、切换状态）在 app.js。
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
function itemImage(item, className = "") {
  const img = h("img", { src: item.image, alt: item.name, class: className, draggable: "false" });
  img.addEventListener("error", () => {
    const ph = h("div", { class: "ph", style: `background:${colors[item.color]?.hex || "#bbb"}` }, item.name);
    img.replaceWith(ph);
  }, { once: true });
  return img;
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

// ---------- 信息区：时钟、天气、日程、本周穿着 ----------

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
  const schedule = state.scenario?.schedule || [];
  const info = $("#info");
  info.replaceChildren(
    h("div", { class: "clock" },
      h("div", { class: "greet", "data-clock": "greet" }),
      h("div", { class: "time", "data-clock": "time" }),
      h("div", { class: "date", "data-clock": "date" }),
    ),
    h("div", { class: "weather panel" },
      weatherIcon(w.icon),
      h("div", {},
        h("div", { class: "temp" }, `${w.temp ?? "--"}°`),
        h("div", { class: "cond" }, `${w.city || ""} ${w.condition || ""}`.trim()),
        h("div", { class: "range" }, `${w.temp_low ?? "--"}° / ${w.temp_high ?? "--"}°`),
      ),
    ),
    h("div", { class: "schedule panel" },
      h("div", { class: "panel-title" }, "今天的日程"),
      schedule.length
        ? h("ul", {}, schedule.map((e) => h("li", {},
            h("span", { class: "t" }, e.time),
            h("span", { class: "title" }, e.title),
            e.place ? h("span", { class: "place" }, e.place) : null,
          )))
        : h("div", { class: "empty" }, "今天没有安排"),
    ),
    renderWearlog(state.today, wearEntries, justAddedDate),
  );
}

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
  return h("div", { class: "wearlog panel" },
    h("div", { class: "panel-title" }, "本周穿着记录"),
    h("div", { class: "days" }, days),
  );
}

// ---------- 推荐卡 ----------

function tile(item) {
  return h("figure", { class: "tile" }, itemImage(item), h("figcaption", {}, item.name));
}

function dots(index, total) {
  const wrap = h("div", { class: "dots" });
  for (let i = 0; i < total; i++) wrap.append(h("i", { class: i === index ? "on" : "" }));
  wrap.append(h("span", { class: "count" }, `${index + 1}/${total}`));
  return wrap;
}

export function outfitView(outfit, index, total, { confirmed, temp } = {}) {
  const ids = sortByCategory(outfit.items).filter((id) => wardrobe[id]);
  const tiles = ids.map((id) => tile(wardrobe[id]));
  // 天热不需要外套时，第 4 格写明原因，而不是空着
  if (!ids.some((id) => wardrobe[id].category === "outer")) {
    tiles.unshift(h("figure", { class: "tile none" }, temp >= 20 ? `☀ ${temp}°C\n今天不用穿外套` : "今天不用穿外套"));
  }
  return [
    h("div", { class: "card-head" },
      h("div", {},
        h("div", { class: "card-title" }, index === 0 ? "今天穿这套" : "也可以这样穿"),
        confirmed
          ? h("div", { class: "stamp" }, "✓ 已记录为今天的穿搭")
          : h("div", { class: "card-sub" }, "只从你的衣柜里搭配"),
      ),
      dots(index, total),
    ),
    h("div", { class: "collage" }, tiles),
    h("div", { class: "tags" }, (outfit.tags || []).map((t) =>
      h("span", { class: "tag" }, h("span", {}, TAG_ICON[t.icon] || "•"), t.text))),
    h("div", { class: "reason" }, outfit.reason,
      outfit.reason_source === "llm" ? h("span", { class: "ai", title: "这句理由由大模型生成" }, "AI") : null),
    h("div", { class: "hint" },
      h("span", {}, "👋 挥手换一套 · 👍 就穿这套"),
      h("kbd", {}, "← → 换一套 · Enter 确认"),
    ),
  ];
}

export function gapView(gap, index, total) {
  const p = gap.product;
  const matchIds = sortByCategory(gap.matches || []).filter((id) => wardrobe[id]);
  return [
    h("div", { class: "card-head" },
      h("span", { class: "gap-badge" }, "衣柜缺口"),
      total > 1 ? dots(index, total) : null,
    ),
    h("div", {},
      h("div", { class: "gap-headline" }, gap.headline),
      h("div", { class: "gap-why" }, gap.why),
    ),
    h("div", { class: "product" },
      h("figure", { class: "tile" },
        itemImage(p),
        h("span", { class: "sample-badge" }, "示例"),
      ),
      h("div", { class: "product-info" },
        h("div", { class: "product-name" }, p.name),
        h("div", { class: "product-price" }, `¥${p.price}`, h("small", {}, p.shop || "")),
        h("div", { class: "qr" },
          qrBox(p.link),
          h("div", { class: "qr-text" }, "手机扫码，去淘宝看同款"),
        ),
      ),
    ),
    h("div", {},
      h("div", { class: "matches-title" }, "买了能搭配你的这 ", h("b", {}, String(matchIds.length)), " 件"),
      h("div", { class: "matches" }, matchIds.map((id) => itemImage(wardrobe[id]))),
    ),
    h("div", { class: "hint" },
      h("span", {}, "商品为示例，非真实在售"),
      h("kbd", {}, total > 1 ? "← → 下一条 · Enter 返回" : "Enter 返回推荐"),
    ),
  ];
}

export function noGapView() {
  return [
    h("div", { class: "loading" },
      h("div", { class: "gap-headline" }, "衣柜够用 👍"),
      h("div", { class: "gap-why" }, "今天的天气和日程，你现有的衣服都能搭好，不用买新的。"),
    ),
    h("div", { class: "hint" }, h("span", {}, ""), h("kbd", {}, "Enter 返回推荐")),
  ];
}

export function loadingView(text = "正在为你搭配…") {
  return [h("div", { class: "loading" }, h("div", { class: "spinner" }), h("div", {}, text))];
}

export function errorView(text) {
  return [h("div", { class: "loading" }, h("div", {}, "😵"), h("div", {}, text), h("kbd", {}, "按 S 重试"))];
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

// ---------- 卡片切换动画 ----------

// 换卡片内容。dir = 1 往左滑走（下一套），-1 往右滑走（上一套），0 淡入淡出
export async function swapCard(nodes, dir = 0) {
  const body = $("#card .card-body");
  body.getAnimations().forEach((a) => a.finish());   // 连续快速按键时，先结束上一次动画
  const dx = dir * 70;
  if (body.childElementCount) {
    await body.animate(
      [{ transform: "none", opacity: 1 }, { transform: `translateX(${-dx}px)`, opacity: 0 }],
      { duration: 170, easing: "ease-in" },
    ).finished.catch(() => {});
  }
  body.replaceChildren(...nodes);
  body.animate(
    [{ transform: `translateX(${dx}px)`, opacity: 0 }, { transform: "none", opacity: 1 }],
    { duration: 260, easing: "cubic-bezier(.2,.8,.2,1)" },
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

// 角落显示当前识别到的手势（阶段 4 接入；现在键盘操作也会显示，方便演示）
let chipTimer = null;
export function setGesture(text, ms = 1200) {
  const el = $("#gesture-chip");
  el.textContent = text;
  el.classList.add("show");
  clearTimeout(chipTimer);
  if (ms) chipTimer = setTimeout(() => el.classList.remove("show"), ms);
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
