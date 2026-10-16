"""智能穿搭镜 · 一键启动

    python run.py          （Windows）
    python3 run.py         （Mac）

启动后浏览器会自动打开镜子界面。按 Ctrl+C 停止。
"""
import sys

if sys.version_info < (3, 8):
    print("需要 Python 3.8 或以上版本，当前是", sys.version.split()[0])
    sys.exit(1)

# Windows 控制台默认 GBK，统一成 utf-8，避免中文日志报错
for stream in (sys.stdout, sys.stderr):
    try:
        stream.reconfigure(encoding="utf-8")
    except Exception:
        pass

import threading
import webbrowser

from server import app, config


def main():
    httpd = None
    port = config.PORT
    for candidate in range(port, port + 10):  # 端口被占用就往后试
        try:
            httpd = app.serve(candidate)
            port = candidate
            break
        except OSError:
            continue
    if httpd is None:
        print(f"端口 {config.PORT}~{config.PORT + 9} 都被占用了，请在 .env 里改 PORT")
        sys.exit(1)

    url = f"http://localhost:{port}/"
    llm_mode = f"已连接 {config.LLM_MODEL_TEXT}" if config.llm_enabled() else "演示模式（未配置 LLM_API_KEY）"
    print("=" * 52)
    print("  智能穿搭镜 已启动")
    print(f"  打开：{url}")
    print(f"  大模型：{llm_mode}")
    print(f"  天气：{'真实天气 · ' + config.CITY_NAME if config.WEATHER_MODE == 'live' else '演示场景'}")
    print("  键盘：空格 唤醒 · ←/→ 换一套 · Enter 确认 · S 切场景 · D 调试面板")
    print("  停止：Ctrl+C")
    print("=" * 52)

    # 后台预先算好推荐，打开页面时不用等
    threading.Thread(target=app._recommend, daemon=True).start()
    if config.OPEN_BROWSER:
        threading.Timer(1.0, lambda: webbrowser.open(url)).start()
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\n已停止")
        httpd.server_close()


if __name__ == "__main__":
    main()
