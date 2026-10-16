// 摄像头：打开前置摄像头当镜子背景。
// 阶段 4 的手势识别、阶段 5 的「穿过即录入」都复用这一路画面，不会重复打开摄像头。

const video = document.getElementById("camera");

export const camera = {
  video,
  status: "未启动",   // 显示在调试面板里
  ready: false,

  async start() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      this.status = "浏览器不支持摄像头（请用 Chrome / Edge，并通过 localhost 打开）";
      return false;
    }
    try {
      this.status = "正在请求权限…";
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: "user", width: { ideal: 1280 }, height: { ideal: 720 } },
        audio: false,
      });
      video.srcObject = stream;
      await video.play().catch(() => {});
      this.ready = true;
      this.status = `已开启 ${video.videoWidth}×${video.videoHeight}`;
      document.body.classList.add("has-camera");
      return true;
    } catch (err) {
      // 没有摄像头 / 用户拒绝：界面照常可用，背景用深色渐变
      this.status = err.name === "NotAllowedError" ? "用户未允许使用摄像头" : `无法打开摄像头：${err.name}`;
      return false;
    }
  },

  // 截取当前一帧，返回 JPEG 的 dataURL（阶段 5 识别衣服时用）。
  // 注意：只在用户确认后才调用并上传，见 CLAUDE.md 的隐私说法。
  captureFrame(maxWidth = 960) {
    if (!this.ready || !video.videoWidth) return null;
    const scale = Math.min(1, maxWidth / video.videoWidth);
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(video.videoWidth * scale);
    canvas.height = Math.round(video.videoHeight * scale);
    canvas.getContext("2d").drawImage(video, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/jpeg", 0.85);
  },
};
