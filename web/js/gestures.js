// 手势识别：用 MediaPipe 在浏览器里识别手，然后交给 gesture-detector.js 判定动作。
//
// 隐私：识别全部在本机浏览器里完成，画面不上传。
// 用的是 MediaPipe tasks-vision 0.10.35（web/vendor/mediapipe/），这个版本不会向外发送任何数据；
// 新的 1.x 版本会定时把使用统计发给 Google，所以没有用（见 web/vendor/README.md）。
//
// 流程：摄像头画面 → MediaPipe（找到手的 21 个关键点 + 手势名）→ 换算成屏幕坐标
//      → GestureDetector 判定 → 调用 app.js 传进来的 actions（和键盘用的是同一批函数）

import { FilesetResolver, GestureRecognizer } from "../vendor/mediapipe/vision_bundle.mjs";
import { GestureDetector, GESTURE_LABEL } from "./gesture-detector.js";

const MODEL_PATH = "vendor/mediapipe/gesture_recognizer.task";
const WASM_PATH = "vendor/mediapipe/wasm";
const MIN_FRAME_GAP_MS = 45;   // 最多每秒处理约 22 帧，省电脑性能（挥手判定用不着更快）

export const gestures = {
  status: "未启动",   // 显示在调试面板里
  fps: 0,
  last: "—",          // 最近一次识别到的手势
};

let recognizer = null;
let detector = new GestureDetector();
let cursor = null;    // 屏幕上的手部光标
let lastVideoTime = -1;
let lastRun = 0;
let frameCount = 0;
let fpsSince = 0;
let smooth = null;    // 平滑后的光标位置（直接用原始坐标光标会抖）

// 启动。video：摄像头的 <video>；actions：{ isAwake, wake, next, primary, touch }；ui：界面函数
export async function startGestures(video, actions, ui) {
  cursor = document.getElementById("hand-cursor");
  gestures.status = "正在加载手势模型…";
  try {
    const fileset = await FilesetResolver.forVisionTasks(WASM_PATH);
    recognizer = await createRecognizer(fileset);
  } catch (err) {
    gestures.status = `手势模型加载失败：${err.message || err}（键盘照常可用）`;
    console.error(err);
    return false;
  }
  fpsSince = performance.now();
  requestAnimationFrame(function loop(now) {
    try {
      tick(video, now, actions, ui);
    } catch (err) {
      // 单帧出错不要让整个循环停掉
      console.error(err);
    }
    requestAnimationFrame(loop);
  });
  return true;
}

// 优先用显卡（GPU）算，快很多；个别电脑显卡不支持时退回 CPU
async function createRecognizer(fileset) {
  const options = (delegate) => ({
    baseOptions: { modelAssetPath: MODEL_PATH, delegate },
    runningMode: "VIDEO",
    numHands: 1,                     // 只认一只手：镜子前一般只有一个人，也少些误触
    minHandDetectionConfidence: 0.6,
    minHandPresenceConfidence: 0.6,
    minTrackingConfidence: 0.5,
  });
  try {
    const r = await GestureRecognizer.createFromOptions(fileset, options("GPU"));
    gestures.status = "已就绪（GPU）";
    return r;
  } catch (err) {
    console.warn("GPU 模式失败，改用 CPU：", err);
    const r = await GestureRecognizer.createFromOptions(fileset, options("CPU"));
    gestures.status = "已就绪（CPU）";
    return r;
  }
}

function tick(video, now, actions, ui) {
  if (!recognizer || video.readyState < 2 || !video.videoWidth) return;
  // 同一帧画面不重复识别；限制频率
  if (video.currentTime === lastVideoTime || now - lastRun < MIN_FRAME_GAP_MS) return;
  lastVideoTime = video.currentTime;
  lastRun = now;

  const result = recognizer.recognizeForVideo(video, now);
  countFps(now);

  const hand = toScreen(result, video);
  const awake = actions.isAwake();
  const out = detector.update(now, hand, awake);

  drawCursor(hand, out);
  showGesture(out, ui);
  if (hand) actions.touch();   // 有人在镜子前比划，就不要自动回到待机

  if (!awake) ui.setWakeProgress(out.gesture === "Open_Palm" ? out.progress : 0);

  if (out.action === "wake") {
    actions.touch("✋ 唤醒");
    actions.wake();
  } else if (out.action === "next") {
    actions.touch(out.gesture === "Wave" ? "👋 挥手 · 换一套" : "👎 换一套");
    actions.next(out.dir);
  } else if (out.action === "confirm") {
    actions.touch("👍 确认");
    actions.primary();
  }
}

// 把 MediaPipe 的结果（0~1 的画面坐标，没镜像）换算成屏幕像素坐标（镜像过）。
// 摄像头画面是用 object-fit: cover 铺满屏幕的，四周会被裁掉一部分，这里按同样的方式换算，
// 光标才会正好落在镜子里你的手上。
function toScreen(result, video) {
  const lm = result.landmarks?.[0];
  if (!lm) return null;
  const vw = innerWidth, vh = innerHeight;
  const scale = Math.max(vw / video.videoWidth, vh / video.videoHeight);
  const dispW = video.videoWidth * scale, dispH = video.videoHeight * scale;
  const offX = (vw - dispW) / 2, offY = (vh - dispH) / 2;
  const px = (p) => ({ x: offX + (1 - p.x) * dispW, y: offY + p.y * dispH });   // 1 - x：左右镜像

  // 手掌中心 = 手腕(0)、食指根(5)、小指根(17) 三点的平均，比指尖稳
  const w = px(lm[0]), a = px(lm[5]), b = px(lm[17]), m = px(lm[9]);
  const center = { x: (w.x + a.x + b.x) / 3, y: (w.y + a.y + b.y) / 3 };
  const palm = Math.hypot(m.x - w.x, m.y - w.y);   // 手掌大小：手腕到中指根
  const g = result.gestures?.[0]?.[0];
  return {
    x: center.x,
    y: center.y,
    palm,
    gesture: g?.categoryName || "None",
    score: g?.score || 0,
    frameHeight: dispH,
  };
}

function drawCursor(hand, out) {
  if (!cursor) return;
  if (!hand || out.tooFar) {
    cursor.classList.remove("show");
    smooth = null;
    return;
  }
  // 指数平滑：新位置只占 40%，光标不会跟着识别误差抖动
  smooth = smooth
    ? { x: smooth.x + (hand.x - smooth.x) * 0.4, y: smooth.y + (hand.y - smooth.y) * 0.4 }
    : { x: hand.x, y: hand.y };
  cursor.style.transform = `translate(${smooth.x}px, ${smooth.y}px)`;
  cursor.style.setProperty("--p", out.progress || 0);
  cursor.classList.add("show");
  cursor.classList.toggle("fire", !!out.action);
}

let lastShown = null;
let quietUntil = 0;
function showGesture(out, ui) {
  // 触发动作时由 actions.touch(label) 显示「👋 挥手 · 换一套」这类文字，1.2 秒内不覆盖它
  const now = performance.now();
  if (out.action) {
    quietUntil = now + 1200;
    lastShown = null;
    return;
  }
  if (now < quietUntil) return;
  const name = out.tooFar ? "TooFar" : out.gesture;
  if (name === lastShown) return;
  lastShown = name;
  if (!name) {
    ui.hideGesture();
    return;
  }
  const label = name === "TooFar" ? "🖐 离镜子近一点" : GESTURE_LABEL[name] || name;
  gestures.last = label;
  ui.setGesture(label, 0);   // 0 = 一直显示，直到手势变化
}

function countFps(now) {
  frameCount++;
  if (now - fpsSince >= 1000) {
    gestures.fps = Math.round((frameCount * 1000) / (now - fpsSince));
    frameCount = 0;
    fpsSince = now;
  }
}
