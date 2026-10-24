# 第三方库（全部放本地，不走国外 CDN）

| 文件夹 | 库 | 版本 | 许可 | 来源 |
|---|---|---|---|---|
| `qrcode/` | qrcode-generator（Kazuhiko Arase） | 1.4.4 | MIT | npm 包 `qrcode-generator@1.4.4`，只保留 `qrcode.js`（SHA-1 63f77122…40e7 为 npm 包校验值） |

| `mediapipe/` | MediaPipe tasks-vision（Google） | 0.10.35 | Apache-2.0 | npm 包 `@mediapipe/tasks-vision@0.10.35`（SHA-1 ae1ff52d…f946f），只保留 `vision_bundle.mjs` 和 `wasm/` 里的 SIMD / 非 SIMD 两套文件；模型 `gesture_recognizer.task` 来自 storage.googleapis.com/mediapipe-models/gesture_recognizer/gesture_recognizer/float16/1/（SHA-256 97952348…0482）；`LICENSE` 为 Apache-2.0 原文 |

**为什么 MediaPipe 用 0.10.35 而不用更新的 1.x**：1.x 版本会每 60 秒把使用统计（性能、调用次数，不含画面）发给 Google（`odml.pa.googleapis.com`），而且没有开关可以关。0.10.35 不发送任何数据，和我们「手势识别全部在本地完成」的说法一致，评委没网时也不会有失败的网络请求。升级前先搜一下新版本 `vision_bundle.mjs` 里有没有 `googleapis.com`。

新增库时在这里登记一行，并把许可文件一起放进对应文件夹。
