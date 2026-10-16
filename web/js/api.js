// 和后端（server/app.py）通信的所有函数都放在这里。
// 接口说明见 CLAUDE.md 的「接口」表。

async function request(method, url, body) {
  const options = { method, headers: {} };
  if (body !== undefined) {
    options.headers["Content-Type"] = "application/json";
    options.body = JSON.stringify(body);
  }
  const resp = await fetch(url, options);
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    throw new Error(data.error || `${method} ${url} 失败（${resp.status}）`);
  }
  return data;
}

const get = (url) => request("GET", url);
const post = (url, body = {}) => request("POST", url, body);

export const api = {
  state: () => get("/api/state"),                         // 场景、天气、日程、运行模式
  wardrobe: () => get("/api/wardrobe"),                   // 衣柜 + 颜色表
  recommend: () => get("/api/recommend"),                 // 3 套推荐 + 缺口推荐
  refresh: () => post("/api/recommend/refresh"),          // 强制重算推荐
  setScenario: (index) => post("/api/scenario", { index }),
  confirm: (items, source = "confirm") => post("/api/confirm", { items, source }),
  wearlog: () => get("/api/wearlog"),                     // 最近 7 天穿着记录
  recognize: (image, fallbackItems) => post("/api/recognize", { image, fallback_items: fallbackItems }),
};
