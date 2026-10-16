"""数据读写：衣柜、商品、场景、穿着记录。

数据都是 JSON 文件，统一用 utf-8 读写（Windows 默认 GBK，不写 encoding 会乱码）。
"""
import json
import threading
from datetime import date, timedelta
from pathlib import Path

from . import config

_lock = threading.Lock()

WARDROBE_FILE = config.DATA_DIR / "wardrobe.json"
PRODUCTS_FILE = config.DATA_DIR / "products.json"
SCENARIO_FILE = config.DATA_DIR / "scenario.json"
WEAR_LOG_FILE = config.DATA_DIR / "wear_log.json"
WEAR_SEED_FILE = config.DATA_DIR / "wear_log.seed.json"


def read_json(path: Path, default=None):
    if not path.exists():
        return default
    return json.loads(path.read_text(encoding="utf-8"))


def write_json(path: Path, data) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    tmp.replace(path)


# ---------- 衣柜 ----------
def wardrobe() -> list:
    return read_json(WARDROBE_FILE, {"items": []})["items"]


def wardrobe_by_id() -> dict:
    return {it["id"]: it for it in wardrobe()}


def add_wardrobe_item(item: dict) -> dict:
    with _lock:
        data = read_json(WARDROBE_FILE, {"items": []})
        data["items"].append(item)
        write_json(WARDROBE_FILE, data)
    return item


# ---------- 商品 ----------
def products() -> list:
    return read_json(PRODUCTS_FILE, {"items": []})["items"]


# ---------- 场景 ----------
_scenario_index = None


def scenarios() -> list:
    return read_json(SCENARIO_FILE, {"scenarios": []})["scenarios"]


def scenario_index() -> int:
    global _scenario_index
    if _scenario_index is None:
        _scenario_index = read_json(SCENARIO_FILE, {}).get("default", 0)
    return _scenario_index


def set_scenario_index(i: int) -> int:
    global _scenario_index
    n = len(scenarios())
    _scenario_index = i % n if n else 0
    return _scenario_index


def current_scenario() -> dict:
    items = scenarios()
    return items[scenario_index()] if items else {}


# ---------- 穿着记录 ----------
def _real_log() -> list:
    return read_json(WEAR_LOG_FILE, {"entries": []})["entries"]


def wear_log(today: date = None) -> list:
    """真实记录 + 演示种子记录（种子按“几天前”换算成日期；同一天有真实记录时以真实为准）。"""
    today = today or date.today()
    entries = {e["date"]: e for e in _real_log()}
    seed = read_json(WEAR_SEED_FILE, {"entries": []})["entries"]
    for s in seed:
        d = (today - timedelta(days=s["days_ago"])).isoformat()
        entries.setdefault(d, {"date": d, "items": s["items"], "source": "seed"})
    return sorted(entries.values(), key=lambda e: e["date"], reverse=True)


def record_wear(items: list, source: str = "confirm", today: date = None) -> dict:
    today = today or date.today()
    entry = {"date": today.isoformat(), "items": items, "source": source}
    with _lock:
        data = read_json(WEAR_LOG_FILE, {"entries": []})
        data["entries"] = [e for e in data["entries"] if e["date"] != entry["date"]]
        data["entries"].append(entry)
        write_json(WEAR_LOG_FILE, data)
    return entry


def days_since_worn(today: date = None) -> dict:
    """{item_id: 距今天数}，只统计今天以前的记录。"""
    today = today or date.today()
    result = {}
    for e in wear_log(today):
        d = date.fromisoformat(e["date"])
        delta = (today - d).days
        if delta <= 0:
            continue
        for item_id in e["items"]:
            if item_id not in result or delta < result[item_id]:
                result[item_id] = delta
    return result
