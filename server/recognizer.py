"""穿过即录入：镜前截一帧，让看图模型判断穿的是衣柜里的哪几件。

结果只是“建议”，界面上要用户 👍 确认后才写入穿着记录。
没有大模型时返回演示结果（当前推荐的那一套），保证流程能完整演示。
"""
from . import config, llm, store


def recognize(image_data_url: str, fallback_items: list = None) -> dict:
    items = store.wardrobe()
    catalog = "\n".join(
        f"{it['id']}: {it['name']}（{it['color']}，{it['subcategory']}）" for it in items
    )
    prompt = (
        "这是一个人站在镜子前的照片。下面是他衣柜里的衣服清单：\n"
        f"{catalog}\n\n"
        "请判断照片里这个人身上穿的是清单里的哪几件（看颜色和款式）。"
        "看不清或不在清单里的不要硬选。如果有明显不在清单里的衣服，写进 unknown。\n"
        '只输出 JSON：{"matched": ["top_02", ...], "unknown": [{"category": "上衣", "desc": "红色格子衬衫"}]}'
    )
    if config.llm_enabled() and image_data_url:
        result, source = llm.chat_json(
            [llm.image_message(prompt, image_data_url)],
            model=config.LLM_MODEL_VISION,
            temperature=0.1,
        )
        if result:
            valid = {it["id"] for it in items}
            matched = [i for i in result.get("matched", []) if i in valid]
            unknown = [u for u in result.get("unknown", []) if isinstance(u, dict)][:3]
            return {"matched": matched, "unknown": unknown, "source": source}

    return {
        "matched": list(fallback_items or []),
        "unknown": [],
        "source": "demo",
        "note": "演示模式：未连接看图模型，返回当前推荐的那一套",
    }
