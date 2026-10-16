"""大模型调用层（OpenAI 兼容接口）。

默认通义千问；换成中转站的 Claude / GPT 只需改 .env 里的 LLM_BASE_URL、LLM_API_KEY、模型名。
- 有 key：真实调用，成功结果写入 data/cache/，供之后的演示模式回放
- 没 key 或调用失败：先查缓存，查不到返回 None，由调用方用规则结果兜底
"""
import hashlib
import json
import re
import urllib.error
import urllib.request

from . import config
from .store import read_json, write_json

last_error = None  # 最近一次错误，显示在调试面板


def _cache_path(key: str):
    return config.CACHE_DIR / f"{key}.json"


def make_cache_key(*parts) -> str:
    raw = json.dumps(parts, ensure_ascii=False, sort_keys=True)
    return hashlib.sha1(raw.encode("utf-8")).hexdigest()[:16]


def _extract_json(text: str):
    """模型有时会包 ```json 代码块或多说几句，这里尽量把 JSON 抠出来。"""
    text = text.strip()
    fence = re.search(r"```(?:json)?\s*(.*?)```", text, re.S)
    if fence:
        text = fence.group(1).strip()
    try:
        return json.loads(text)
    except json.JSONDecodeError:
        pass
    start, end = text.find("{"), text.rfind("}")
    if start != -1 and end > start:
        return json.loads(text[start : end + 1])
    raise ValueError("模型返回的不是 JSON")


def _post(model: str, messages: list, temperature: float) -> str:
    payload = {"model": model, "messages": messages, "temperature": temperature}
    if "aliyuncs.com" in config.LLM_BASE_URL:
        # 百炼专有参数：关闭深度思考，否则 qwen3.x 系列会先“想”很久再回答，容易超时
        payload["enable_thinking"] = config.LLM_ENABLE_THINKING
    body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    req = urllib.request.Request(
        config.LLM_BASE_URL + "/chat/completions",
        data=body,
        headers={
            "Content-Type": "application/json",
            "Authorization": f"Bearer {config.LLM_API_KEY}",
        },
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=config.LLM_TIMEOUT) as resp:
        data = json.loads(resp.read().decode("utf-8"))
    return data["choices"][0]["message"]["content"]


def chat_json(messages: list, model: str = None, cache_key: str = None, temperature: float = 0.4):
    """调用模型并解析 JSON。返回 (结果 or None, 来源)，来源为 llm / cache / none。"""
    global last_error
    model = model or config.LLM_MODEL_TEXT

    if config.llm_enabled():
        try:
            content = _post(model, messages, temperature)
            if isinstance(content, list):  # 部分接口返回分段内容
                content = "".join(p.get("text", "") for p in content if isinstance(p, dict))
            result = _extract_json(content)
            if cache_key:
                write_json(_cache_path(cache_key), result)
            last_error = None
            return result, "llm"
        except urllib.error.HTTPError as exc:
            detail = exc.read().decode("utf-8", "ignore")[:300]
            last_error = f"HTTP {exc.code}: {detail}"
        except Exception as exc:
            last_error = f"{type(exc).__name__}: {exc}"
        print(f"[llm] 调用失败，改用缓存/规则结果：{last_error}")

    if cache_key:
        cached = read_json(_cache_path(cache_key))
        if cached is not None:
            return cached, "cache"
    return None, "none"


def image_message(text: str, image_data_url: str) -> dict:
    """组装一条带图片的用户消息（OpenAI 兼容格式，Qwen-VL / GPT / Claude 中转均支持）。"""
    return {
        "role": "user",
        "content": [
            {"type": "image_url", "image_url": {"url": image_data_url}},
            {"type": "text", "text": text},
        ],
    }
