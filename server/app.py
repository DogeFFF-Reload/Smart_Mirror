"""零依赖 HTTP 服务：托管 web/ 下的镜子界面 + 提供 JSON 接口。

只用 Python 标准库，评委电脑装了 Python 3.8+ 即可运行，不需要 pip install。
"""
import json
import mimetypes
import threading
from datetime import date
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse

from . import config, llm, recognizer, recommender, store, weather

mimetypes.add_type("application/wasm", ".wasm")
mimetypes.add_type("text/javascript", ".js")
mimetypes.add_type("text/javascript", ".mjs")
mimetypes.add_type("application/octet-stream", ".task")
mimetypes.add_type("image/webp", ".webp")

_rec_cache = {}
_rec_lock = threading.Lock()
# 同一时间只算一份推荐：run.py 启动时后台在算，页面又来请求时，让页面等它算完直接用结果，
# 而不是再调用一次大模型（多花钱，还更慢）
_compute_lock = threading.Lock()


def _state() -> dict:
    sc = store.current_scenario()
    w, w_source = weather.get_weather(sc)
    return {
        "scenario": {"name": sc.get("name"), "time": sc.get("time"), "schedule": sc.get("schedule", [])},
        "scenario_index": store.scenario_index(),
        "scenario_count": len(store.scenarios()),
        "weather": w,
        "mode": {
            "llm": "live" if config.llm_enabled() else "demo",
            "llm_model": config.LLM_MODEL_TEXT,
            "weather": w_source,
            "llm_error": llm.last_error,
        },
        "today": date.today().isoformat(),
    }


def _recommend(force: bool = False) -> dict:
    sc = store.current_scenario()
    w, _ = weather.get_weather(sc)
    log_sig = json.dumps(store.wear_log()[:3], ensure_ascii=False)
    key = (store.scenario_index(), json.dumps(w, ensure_ascii=False, sort_keys=True), log_sig)
    with _rec_lock:
        if not force and key in _rec_cache:
            return _rec_cache[key]
    with _compute_lock:
        # 拿到锁时，可能别的线程刚算完同一份，再查一次
        with _rec_lock:
            if not force and key in _rec_cache:
                return _rec_cache[key]
        result = recommender.recommend(sc, w)
        # 配了 key 但这次调用失败（退回了规则结果）时不缓存，下次请求会重新调用大模型
        if config.llm_enabled() and result.get("source") == "rules":
            return result
        with _rec_lock:
            _rec_cache[key] = result
        return result


def _wearlog(days: int = 7) -> list:
    return store.wear_log()[:days]


class Handler(BaseHTTPRequestHandler):
    server_version = "SmartMirror/0.1"

    # ---- 工具方法 ----
    def _send_json(self, data, status: int = 200):
        body = json.dumps(data, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _read_json(self) -> dict:
        length = int(self.headers.get("Content-Length") or 0)
        if not length:
            return {}
        return json.loads(self.rfile.read(length).decode("utf-8"))

    def _send_file(self, rel: str):
        rel = rel.lstrip("/") or "index.html"
        path = (config.WEB_DIR / rel).resolve()
        # 防止 ../ 访问到 web 目录以外的文件
        if config.WEB_DIR.resolve() not in path.parents and path != config.WEB_DIR.resolve():
            return self._send_json({"error": "forbidden"}, 403)
        if path.is_dir():
            path = path / "index.html"
        if not path.exists():
            return self._send_json({"error": "not found", "path": rel}, 404)
        ctype = mimetypes.guess_type(str(path))[0] or "application/octet-stream"
        if ctype.startswith("text/") or ctype.endswith("javascript") or ctype.endswith("json"):
            ctype += "; charset=utf-8"
        data = path.read_bytes()
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        # 开发阶段不缓存页面和脚本；图片、模型文件可以缓存
        cacheable = path.suffix in (".png", ".jpg", ".webp", ".wasm", ".task")
        self.send_header("Cache-Control", "max-age=3600" if cacheable else "no-store")
        self.end_headers()
        self.wfile.write(data)

    def log_message(self, fmt, *args):  # 只打印接口请求，静态文件不刷屏
        if self.path.startswith("/api/"):
            print(f"[api] {self.command} {self.path} -> {args[1] if len(args) > 1 else ''}")

    # ---- 路由 ----
    def do_GET(self):
        path = urlparse(self.path).path
        try:
            if path == "/api/state":
                return self._send_json(_state())
            if path == "/api/wardrobe":
                return self._send_json({"items": store.wardrobe(), "colors": recommender.COLORS})
            if path == "/api/recommend":
                return self._send_json(_recommend())
            if path == "/api/wearlog":
                return self._send_json({"entries": _wearlog()})
            return self._send_file(path)
        except Exception as exc:
            print(f"[error] {path}: {exc!r}")
            return self._send_json({"error": str(exc)}, 500)

    def do_POST(self):
        path = urlparse(self.path).path
        try:
            body = self._read_json()
            if path == "/api/scenario":
                idx = store.set_scenario_index(int(body.get("index", 0)))
                return self._send_json({"scenario_index": idx, **_state()})
            if path == "/api/recommend/refresh":
                return self._send_json(_recommend(force=True))
            if path == "/api/confirm":
                items = [i for i in body.get("items", []) if i in store.wardrobe_by_id()]
                entry = store.record_wear(items, source=body.get("source", "confirm"))
                return self._send_json({"ok": True, "entry": entry, "entries": _wearlog()})
            if path == "/api/recognize":
                result = recognizer.recognize(body.get("image", ""), body.get("fallback_items"))
                return self._send_json(result)
            return self._send_json({"error": "not found"}, 404)
        except Exception as exc:
            print(f"[error] {path}: {exc!r}")
            return self._send_json({"error": str(exc)}, 500)


def serve(port: int = None):
    port = port or config.PORT
    httpd = ThreadingHTTPServer(("127.0.0.1", port), Handler)
    return httpd
