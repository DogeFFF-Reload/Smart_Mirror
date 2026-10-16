"""读取配置：项目根目录下的 .env（可选）+ 环境变量。

只用标准库，Mac / Windows 通用。所有路径用 pathlib 拼接，不手写斜杠。
"""
import os
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT / "data"
WEB_DIR = ROOT / "web"
CACHE_DIR = DATA_DIR / "cache"


def _load_env_file(path: Path) -> dict:
    values = {}
    if not path.exists():
        return values
    # utf-8-sig：兼容 Windows 记事本保存时带的 BOM
    for raw in path.read_text(encoding="utf-8-sig").splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, _, value = line.partition("=")
        values[key.strip()] = value.strip().strip('"').strip("'")
    return values


_file_values = _load_env_file(ROOT / ".env")


def get(key: str, default: str = "") -> str:
    """环境变量优先，其次 .env，最后默认值。"""
    return os.environ.get(key) or _file_values.get(key) or default


LLM_BASE_URL = get("LLM_BASE_URL", "https://dashscope.aliyuncs.com/compatible-mode/v1").rstrip("/")
LLM_API_KEY = get("LLM_API_KEY")
LLM_MODEL_VISION = get("LLM_MODEL_VISION", "qwen3.8-max")
LLM_MODEL_TEXT = get("LLM_MODEL_TEXT", "qwen3.8-max")
LLM_TIMEOUT = float(get("LLM_TIMEOUT", "90"))
# 是否开启“深度思考”。开启后更慢（可能几十秒），挑搭配这种小任务不需要，默认关闭。
LLM_ENABLE_THINKING = get("LLM_ENABLE_THINKING", "0") == "1"

WEATHER_MODE = get("WEATHER_MODE", "demo").lower()
CITY_NAME = get("CITY_NAME", "上海")
CITY_LAT = float(get("CITY_LAT", "31.23"))
CITY_LON = float(get("CITY_LON", "121.47"))

PORT = int(get("PORT", "8765"))
OPEN_BROWSER = get("OPEN_BROWSER", "1") == "1"


def llm_enabled() -> bool:
    return bool(LLM_API_KEY)
