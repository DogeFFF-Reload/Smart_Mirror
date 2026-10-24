// 手势判定：把「每一帧手在哪、是什么手势」变成「唤醒 / 换一套 / 确认」这些动作。
//
// 这个文件不碰摄像头、不碰 MediaPipe，只做判断，所以可以用模拟数据测试
// （在浏览器控制台里喂假的手部数据就能验证阈值对不对）。
// 摄像头和 MediaPipe 在 gestures.js 里，它每一帧调用 detector.update(...)。
//
// 防误触的三个办法：
// 1. 保持：手势要连续保持一段时间才算（张开手掌 1 秒唤醒，👍 0.4 秒确认）
// 2. 冷却：触发一次后 1 秒内不再触发，挥手来回摆也只算一次
// 3. 太远的手不理：手掌在画面里太小（说明离镜子很远，可能是路过的人），直接忽略
//
// 所有距离都用「手掌大小」做单位（手腕到中指根部的距离），不写死像素：
// 不同电脑摄像头分辨率、人离镜子远近都不一样，用手掌当尺子就都适用。

export const DEFAULTS = {
  wakeHoldMs: 1000,       // 张开手掌保持多久唤醒
  thumbHoldMs: 400,       // 👍 / 👎 保持多久生效
  minScore: 0.6,          // MediaPipe 手势分数低于这个，当作没识别到
  graceMs: 250,           // 手势中途闪断多久以内不算断（识别偶尔会跳一帧）
  cooldownMs: 1000,       // 触发后的冷却时间
  waveWindowMs: 450,      // 挥手：在这么长时间内……
  waveDistance: 1.6,      // ……横向移动超过 1.6 个手掌大小，算一次挥手
  waveMaxSlope: 0.7,      // 竖直移动不能超过横向的 0.7 倍（否则是上下动，不是挥手）
  minPalm: 0.035,         // 手掌大小至少占画面高度的 3.5%，太小 = 太远，忽略
};

// 手势名（MediaPipe 内置）→ 界面上显示的文字
export const GESTURE_LABEL = {
  Open_Palm: "✋ 张开手掌",
  Thumb_Up: "👍 点赞",
  Thumb_Down: "👎",
  Closed_Fist: "✊ 握拳",
  Pointing_Up: "☝ 食指",
  Victory: "✌ 剪刀手",
  ILoveYou: "🤟",
  None: "🖐 检测到手",
};

export class GestureDetector {
  constructor(options = {}) {
    this.o = { ...DEFAULTS, ...options };
    this.reset();
    this.cooldownUntil = 0;
    this.locked = null;      // 刚触发过、还没松开的手势
  }

  // 手离开画面时清空所有进行中的判断
  reset() {
    this.held = null;        // { name, since, lastSeen }：正在保持的手势
    this.trail = [];         // 最近一段时间手掌中心的位置，用来判断挥手
  }

  // 每一帧调用一次。
  //   t:     时间（毫秒）
  //   hand:  null（没检测到手）或 { x, y, palm, gesture, score, frameHeight }
  //          x, y   手掌中心在屏幕上的位置（像素，已经左右镜像过）
  //          palm   手掌大小（像素）
  //          frameHeight  画面高度（像素），用来判断手是不是太远
  //   awake: 镜子现在是不是醒着（待机时只认「张开手掌」，醒着时才认挥手和点赞）
  // 返回 { action, progress, gesture }
  //   action:   null / "wake" / "next" / "confirm"
  //             next 还会带 dir：1 = 手往左挥，-1 = 手往右挥（卡片顺着手的方向滑走）
  //   progress: 0~1，当前保持的进度（给唤醒进度环、光标圆环用）
  //   gesture:  当前识别到的手势名（给角落提示用），没有手是 null
  update(t, hand, awake) {
    const o = this.o;
    if (!hand || hand.palm < o.minPalm * hand.frameHeight) {
      this.reset();
      // 手离开画面超过半秒，才算「松开」了刚触发的手势（跟踪偶尔丢一帧不算）
      if (t - (this.lastHandAt ?? -Infinity) > 500) this.locked = null;
      return { action: null, progress: 0, gesture: null, tooFar: !!hand };
    }
    this.lastHandAt = t;

    const name = hand.score >= o.minScore ? hand.gesture : "None";
    const cooling = t < this.cooldownUntil;
    // 触发过的手势要先「松开」（换成别的手势）才能再触发：一直竖着 👍 不会连续确认两次
    if (this.locked && name !== this.locked && name !== "None") this.locked = null;

    // ---- 保持类手势：张开手掌（唤醒）、👍（确认）、👎（换一套） ----
    if (this.held && this.held.name === name) {
      this.held.lastSeen = t;
    } else if (this.held && t - this.held.lastSeen <= o.graceMs && name === "None") {
      // 识别偶尔跳一帧「None」，短时间内不算中断
    } else {
      this.held = { name, since: t, lastSeen: t };
    }
    const heldMs = t - this.held.since;
    const holdTarget = this.held.name === this.locked ? null : this.holdTargetFor(this.held.name, awake);
    let progress = holdTarget ? Math.min(1, heldMs / holdTarget.ms) : 0;

    // ---- 挥手：记录手掌轨迹，看最近一小段时间横向移动了多远 ----
    this.trail.push({ t, x: hand.x, y: hand.y });
    while (this.trail.length && t - this.trail[0].t > o.waveWindowMs) this.trail.shift();

    if (cooling) {
      return { action: null, progress: 0, gesture: this.held.name };
    }

    if (holdTarget && progress >= 1) {
      const fired = this.held.name;
      this.fire(t);
      this.locked = fired;
      return { action: holdTarget.action, dir: 1, progress: 1, gesture: fired };
    }

    // 挥手只在醒着时有效；做 👍 / 👎 时不算挥手（手可能顺便移动了一下）
    const thumb = name === "Thumb_Up" || name === "Thumb_Down";
    if (awake && !thumb && this.trail.length >= 4) {
      const first = this.trail[0];
      const dx = hand.x - first.x;
      const dy = hand.y - first.y;
      if (Math.abs(dx) >= o.waveDistance * hand.palm && Math.abs(dy) <= o.waveMaxSlope * Math.abs(dx)) {
        this.fire(t);
        // 屏幕上手往左移（dx < 0）→ 卡片往左滑走 → dir = 1
        return { action: "next", dir: dx < 0 ? 1 : -1, progress: 0, gesture: "Wave" };
      }
    }

    return { action: null, progress, gesture: this.held.name };
  }

  // 哪个手势在什么状态下要保持多久、触发什么
  holdTargetFor(name, awake) {
    if (!awake) return name === "Open_Palm" ? { ms: this.o.wakeHoldMs, action: "wake" } : null;
    if (name === "Thumb_Up") return { ms: this.o.thumbHoldMs, action: "confirm" };
    if (name === "Thumb_Down") return { ms: this.o.thumbHoldMs, action: "next" };
    return null;
  }

  fire(t) {
    this.cooldownUntil = t + this.o.cooldownMs;
    this.reset();
  }
}
