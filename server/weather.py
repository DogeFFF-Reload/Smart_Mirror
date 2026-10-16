"""天气：demo 模式读演示场景；live 模式调用 Open-Meteo（免费、免 key），失败时退回演示场景。"""
import json
import time
import urllib.request

from . import config

_cache = {"at": 0, "data": None}

# WMO 天气代码 → (中文, 图标, 是否下雨)
_WMO = [
    ((0,), "晴", "sun", False),
    ((1, 2), "多云", "cloud", False),
    ((3,), "阴", "cloud", False),
    ((45, 48), "雾", "cloud", False),
    ((51, 53, 55, 56, 57), "毛毛雨", "rain", True),
    ((61, 63, 66, 80, 81), "小雨", "rain", True),
    ((65, 67, 82), "大雨", "rain", True),
    ((71, 73, 75, 77, 85, 86), "雪", "snow", True),
    ((95, 96, 99), "雷雨", "rain", True),
]


def _describe(code: int):
    for codes, text, icon, rain in _WMO:
        if code in codes:
            return text, icon, rain
    return "多云", "cloud", False


def _fetch_live() -> dict:
    url = (
        "https://api.open-meteo.com/v1/forecast"
        f"?latitude={config.CITY_LAT}&longitude={config.CITY_LON}"
        "&current=temperature_2m,weather_code"
        "&daily=temperature_2m_max,temperature_2m_min,precipitation_probability_max"
        "&timezone=auto&forecast_days=1"
    )
    with urllib.request.urlopen(url, timeout=8) as resp:
        raw = json.loads(resp.read().decode("utf-8"))
    code = int(raw["current"]["weather_code"])
    text, icon, rain = _describe(code)
    rain_prob = (raw.get("daily", {}).get("precipitation_probability_max") or [0])[0] or 0
    if rain_prob >= 60 and not rain:
        text, icon, rain = text + "，有雨", "rain", True
    return {
        "city": config.CITY_NAME,
        "temp": round(raw["current"]["temperature_2m"]),
        "temp_high": round(raw["daily"]["temperature_2m_max"][0]),
        "temp_low": round(raw["daily"]["temperature_2m_min"][0]),
        "condition": text,
        "rain": rain,
        "icon": icon,
    }


def get_weather(scenario: dict) -> tuple:
    """返回 (weather, 来源)。来源为 demo / live / demo-fallback。"""
    if config.WEATHER_MODE != "live":
        return scenario.get("weather", {}), "demo"
    if _cache["data"] and time.time() - _cache["at"] < 600:
        return _cache["data"], "live"
    try:
        data = _fetch_live()
        _cache.update(at=time.time(), data=data)
        return data, "live"
    except Exception as exc:  # 没网时不让整个程序挂掉
        print(f"[weather] 获取真实天气失败，使用演示场景：{exc}")
        return scenario.get("weather", {}), "demo-fallback"
