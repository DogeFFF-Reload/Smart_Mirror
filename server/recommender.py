"""推荐逻辑：先规则，后大模型。

1. 规则筛选：按气温、下雨、日程正式程度过滤；最近穿过的降低优先级；配色打分
2. 大模型挑选：把排名靠前的候选交给模型，只允许返回候选编号 + 一句理由
3. 判断缺口：某个必需品类没有任何合格单品时，生成缺口推荐
没有大模型时，第 2 步用规则排名 + 模板理由代替，流程照常。
"""
import itertools
import urllib.parse

from . import llm, store

CATEGORY_ORDER = ["outer", "top", "bottom", "shoes"]
CATEGORY_NAME = {"outer": "外套", "top": "上衣", "bottom": "裤子", "shoes": "鞋"}

# 颜色：是否中性色、深浅（用于上下装对比）、色值（界面上的小色块）
COLORS = {
    "白": {"neutral": True, "tone": "light", "hex": "#F3F1EC"},
    "米": {"neutral": True, "tone": "light", "hex": "#E6DCC8"},
    "灰": {"neutral": True, "tone": "mid", "hex": "#9A9A9A"},
    "卡其": {"neutral": True, "tone": "mid", "hex": "#B9A27E"},
    "驼": {"neutral": True, "tone": "mid", "hex": "#B08A5A"},
    "深灰": {"neutral": True, "tone": "dark", "hex": "#4A4A4C"},
    "藏青": {"neutral": True, "tone": "dark", "hex": "#26324A"},
    "黑": {"neutral": True, "tone": "dark", "hex": "#1C1C1C"},
    "浅蓝": {"neutral": False, "tone": "light", "hex": "#A9C3DD"},
    "牛仔蓝": {"neutral": False, "tone": "mid", "hex": "#4D6A8C"},
    "棕": {"neutral": False, "tone": "dark", "hex": "#6B4A32"},
}

SHORT_COLOR = {"白": "白", "米": "米色", "灰": "灰色", "卡其": "卡其", "驼": "驼色", "深灰": "深灰",
               "藏青": "藏青", "黑": "黑", "浅蓝": "浅蓝", "牛仔蓝": "牛仔", "棕": "棕色"}


def short(item: dict) -> str:
    """简称：灰色针织衫、深灰西裤、黑短靴。"""
    return SHORT_COLOR.get(item["color"], item["color"]) + item["subcategory"]


FORMAL_KEYWORDS = ["答辩", "面试", "汇报", "演讲", "正式", "会议", "典礼", "路演"]
CASUAL_KEYWORDS = ["逛街", "运动", "爬山", "聚餐", "看电影", "周末"]


# ---------- 场景解读 ----------
def build_context(scenario: dict, weather: dict) -> dict:
    temp = weather.get("temp", 20)
    rain = bool(weather.get("rain"))
    events = scenario.get("schedule", [])
    formal_event = next((e for e in events if any(k in e["title"] for k in FORMAL_KEYWORDS)), None)
    casual_event = next((e for e in events if any(k in e["title"] for k in CASUAL_KEYWORDS)), None)
    # 上衣 + 外套 的保暖总分目标：气温越低越高
    warmth_target = max(1, min(9, round((26 - temp) / 2.5)))
    if temp >= 24:
        seasons = {"夏"}
    elif temp >= 15:
        seasons = {"春", "秋"}
    else:
        seasons = {"秋", "冬"}
    return {
        "temp": temp,
        "rain": rain,
        "need_outer": temp < 20,
        "outer_min_warmth": 4 if temp < 8 else (2 if temp < 15 else 1),
        "warmth_target": warmth_target,
        "min_formality": 3 if formal_event else 0,
        "formal_event": formal_event,
        "casual": bool(casual_event) and not formal_event,
        "days_since": store.days_since_worn(),
        "seasons": seasons,
        # 外套理想保暖度（缺口推荐挑商品用）
        "ideal_outer_warmth": 5 if temp < 8 else (3 if temp < 15 else 2),
    }


# ---------- 单品过滤（返回 None 表示合格，否则返回不合格原因） ----------
def _reject_reason(item: dict, ctx: dict):
    cat = item["category"]
    if ctx["min_formality"] and item["formality"] < ctx["min_formality"]:
        return "formality"
    if ctx["rain"] and cat in ("outer", "shoes") and not item.get("rain_ok"):
        return "rain"
    if cat == "outer" and item["warmth"] < ctx["outer_min_warmth"]:
        return "warmth"
    if cat == "top" and not ctx["need_outer"] and item["warmth"] > 2 and ctx["temp"] >= 24:
        return "warmth"
    return None


def _pools(ctx: dict, items: list):
    """按品类分组筛选。某品类全部不合格时，放宽该品类的约束并记录缺口。"""
    needed = ["top", "bottom", "shoes"] + (["outer"] if ctx["need_outer"] else [])
    pools, gaps = {}, []
    for cat in needed:
        group = [it for it in items if it["category"] == cat]
        ok = [it for it in group if _reject_reason(it, ctx) is None]
        if ok:
            pools[cat] = ok
            continue
        reasons = {_reject_reason(it, ctx) for it in group}
        gaps.append({"category": cat, "reasons": sorted(r for r in reasons if r)})
        # 放宽：只保留正式程度要求（比如答辩不能穿卫衣），去掉防雨/保暖要求
        relaxed = [it for it in group if not ctx["min_formality"] or it["formality"] >= ctx["min_formality"]]
        pools[cat] = relaxed or group
    return pools, gaps


# ---------- 搭配打分 ----------
def _color_score(outfit: list) -> float:
    by_cat = {it["category"]: it for it in outfit}
    accents = [it for it in outfit if not COLORS.get(it["color"], {}).get("neutral", True)]
    score = -2.0 * max(0, len(accents) - 1)
    top, bottom = by_cat.get("top"), by_cat.get("bottom")
    if top and bottom:
        t1 = COLORS.get(top["color"], {}).get("tone")
        t2 = COLORS.get(bottom["color"], {}).get("tone")
        if top["color"] == bottom["color"]:
            score -= 1.5
        elif t1 and t2 and t1 != t2:
            score += 1.0
    outer = by_cat.get("outer")
    if outer and top and outer["color"] == top["color"]:
        score -= 1.0
    return score


def _score(outfit: list, ctx: dict) -> float:
    score = 10.0
    warmth = sum(it["warmth"] for it in outfit if it["category"] in ("top", "outer"))
    score -= abs(warmth - ctx["warmth_target"]) * 0.8
    avg_formality = sum(it["formality"] for it in outfit) / len(outfit)
    if ctx["casual"]:
        score -= sum(1.5 for it in outfit if it["formality"] >= 4)
    for it in outfit:
        if it.get("seasons") and not (set(it["seasons"]) & ctx["seasons"]):
            score -= 1.5  # 季节不对：比如 24°C 穿短靴
        if it["category"] == "shoes" and ctx["temp"] >= 20 and it["warmth"] >= 3:
            score -= 1.5
    if ctx["min_formality"]:
        score += (avg_formality - ctx["min_formality"]) * 0.5
    for it in outfit:
        days = ctx["days_since"].get(it["id"])
        if days == 1:
            score -= 4
        elif days == 2:
            score -= 2
        elif days == 3:
            score -= 1
    score += _color_score(outfit)
    return round(score, 2)


def _rank_outfits(pools: dict, ctx: dict) -> list:
    cats = [c for c in CATEGORY_ORDER if c in pools]
    ranked = []
    for combo in itertools.product(*(pools[c] for c in cats)):
        outfit = list(combo)
        ranked.append({"items": outfit, "score": _score(outfit, ctx)})
    ranked.sort(key=lambda o: o["score"], reverse=True)
    return ranked


def _diverse(ranked: list, k: int, min_diff: int = 2) -> list:
    """挑出彼此至少有 min_diff 件不同的搭配，避免三套只差一双鞋。"""
    picked = []
    for o in ranked:
        ids = {it["id"] for it in o["items"]}
        if all(len(ids - {it["id"] for it in p["items"]}) >= min_diff for p in picked):
            picked.append(o)
        if len(picked) == k:
            break
    return picked


# ---------- 标签与模板理由 ----------
def _tags(outfit: list, ctx: dict, weather: dict) -> list:
    by_cat = {it["category"]: it for it in outfit}
    tags = []
    if ctx["rain"]:
        shoes = by_cat.get("shoes")
        if shoes and shoes.get("rain_ok"):
            tags.append({"icon": "rain", "text": f"{weather.get('condition', '下雨')}，{shoes['subcategory']}不怕水"})
        else:
            tags.append({"icon": "rain", "text": "有雨，记得带伞"})
    if ctx["formal_event"]:
        e = ctx["formal_event"]
        tags.append({"icon": "event", "text": f"{e['time']} {e['title']}，穿得正式些"})
    elif ctx["casual"]:
        tags.append({"icon": "casual", "text": "今天轻松一点"})
    # 避开最近穿过的：找出昨天穿过、而这套没用的单品
    worn_yesterday = [i for i, d in ctx["days_since"].items() if d == 1]
    used = {it["id"] for it in outfit}
    skipped = [i for i in worn_yesterday if i not in used]
    if skipped:
        names = store.wardrobe_by_id()
        prefer = [i for i in skipped if names.get(i, {}).get("category") in ("top", "bottom")] or skipped
        item = names.get(prefer[0])
        if item:
            tags.append({"icon": "repeat", "text": f"避开昨天穿的{short(item)}"})
    t = ctx["temp"]
    if t < 15:
        tags.append({"icon": "temp", "text": f"{t}°C，叠穿保暖"})
    elif t >= 24:
        tags.append({"icon": "temp", "text": f"{t}°C，轻薄透气"})
    return tags[:3]


def _template_reason(outfit: list, ctx: dict, variant: int = 0) -> str:
    """没有大模型时的理由模板。按配色和场景挑句式，尽量不重复。"""
    by_cat = {it["category"]: it for it in outfit}
    top, bottom = by_cat.get("top"), by_cat.get("bottom")
    outer, shoes = by_cat.get("outer"), by_cat.get("shoes")
    tone = lambda it: COLORS.get(it["color"], {}).get("tone")
    first = ""
    if top and bottom:
        if tone(top) == "light" and tone(bottom) == "dark":
            look = "上浅下深，看着精神"
        elif tone(top) == tone(bottom):
            look = "同色系，干净不出错"
        else:
            look = "颜色有层次又不跳"
        first = f"{short(top)}配{short(bottom)}，{look}"
    clauses = [first] if first else []
    if ctx["formal_event"]:
        clauses.append([f"{ctx['formal_event']['title']}时显得认真", "上台也足够正式", "正式但不会太拘谨"][variant % 3])
    if outer and ctx["temp"] < 15:
        clauses.append([f"{short(outer)}挡风保暖", f"套上{short(outer)}，早上出门不冷", f"{short(outer)}一披就有气场"][variant % 3])
    elif outer:
        clauses.append(f"早晚凉加件{short(outer)}")
    if shoes and ctx["rain"] and shoes.get("rain_ok"):
        clauses.append(f"{short(shoes)}踩水也不怕")
    elif ctx["casual"] and shoes:
        clauses.append(f"{short(shoes)}走一天也舒服")
    return "，".join(clauses[:3]) + "。"


# ---------- 大模型挑选 ----------
def _llm_pick(candidates: list, ctx: dict, scenario: dict, weather: dict):
    lines = []
    for i, o in enumerate(candidates):
        desc = " + ".join(f"{it['name']}（保暖{it['warmth']}/正式{it['formality']}）" for it in o["items"])
        lines.append(f"{i}. {desc}")
    events = "；".join(f"{e['time']} {e['title']}" for e in scenario.get("schedule", [])) or "无"
    system = (
        "你是一位擅长中性简约学院风的穿搭顾问，为一面智能镜子挑选今天的穿搭。"
        "只能从给定候选里选，不能编造衣柜里没有的衣服。只输出 JSON。"
    )
    user = (
        f"天气：{weather.get('city', '')} {weather.get('condition', '')}，{weather.get('temp')}°C"
        f"（{weather.get('temp_low')}~{weather.get('temp_high')}°C）\n"
        f"日程：{events}\n"
        "候选搭配：\n" + "\n".join(lines) + "\n\n"
        "请选出最好的 3 套（编号互不相同，按推荐程度排序），每套写一句理由。"
        "理由要求：口语化、不超过 30 个字、说出这套为什么适合今天（天气 / 日程 / 配色），不要重复衣服全名。\n"
        '输出格式：{"picks": [{"candidate": 0, "reason": "..."}, ...]}'
    )
    messages = [{"role": "system", "content": system}, {"role": "user", "content": user}]
    key = llm.make_cache_key("pick", system, user)
    result, source = llm.chat_json(messages, cache_key=key)
    if not result:
        return None, source
    picks = []
    seen = set()
    for p in result.get("picks", []):
        try:
            idx = int(p.get("candidate"))
        except (TypeError, ValueError):
            continue
        if 0 <= idx < len(candidates) and idx not in seen:  # 只接受候选里的编号
            seen.add(idx)
            picks.append((idx, str(p.get("reason", "")).strip()))
    return picks, source


# ---------- 缺口推荐 ----------
GAP_ADJ = {"rain": "防水", "warmth": "保暖", "formality": "正式"}


def _compatible(item: dict, product: dict) -> bool:
    if abs(item["formality"] - product["formality"]) > 2:
        return False
    a = COLORS.get(item["color"], {}).get("neutral", True)
    b = COLORS.get(product["color"], {}).get("neutral", True)
    return a or b


def _gap_card(gap: dict, ctx: dict, items: list):
    cat = gap["category"]
    need_rain = "rain" in gap["reasons"]
    need_warm = "warmth" in gap["reasons"]
    min_f = ctx["min_formality"]

    def fits(p):
        if p["category"] != cat:
            return False
        if need_rain and not p.get("rain_ok"):
            return False
        if need_warm and p["warmth"] < ctx["outer_min_warmth"]:
            return False
        return p["formality"] >= min_f

    options = [p for p in store.products() if fits(p)]
    if not options:
        return None
    # 优先：正式程度适中（衣柜百搭）、能搭配的件数多
    def matches_of(p):
        return [it["id"] for it in items if it["category"] != cat and _compatible(it, p)]

    def rank(p):
        warm_fit = -abs(p["warmth"] - ctx["ideal_outer_warmth"]) if cat == "outer" else 0
        formal_fit = -abs(p["formality"] - max(3, min_f))
        return (warm_fit, formal_fit, len(matches_of(p)))

    options.sort(key=rank, reverse=True)
    product = dict(options[0])
    matches = matches_of(product)
    adj = "".join(GAP_ADJ[r] for r in gap["reasons"] if r in GAP_ADJ and r != "formality") or ""
    need = f"{adj}{CATEGORY_NAME[cat]}"
    if need_rain:
        why = f"今天有雨，但你衣柜里的{CATEGORY_NAME[cat]}都不防水"
    elif need_warm:
        why = f"今天 {ctx['temp']}°C，你衣柜里的{CATEGORY_NAME[cat]}都不够厚"
    else:
        why = f"今天的场合需要正式一点的{CATEGORY_NAME[cat]}"
    product["link"] = "https://s.taobao.com/search?q=" + urllib.parse.quote(product["name"])
    return {
        "need": need,
        "why": why,
        "headline": f"你缺一件{need}",
        "detail": f"买了能搭配你现有的 {len(matches)} 件衣服",
        "match_count": len(matches),
        "matches": matches,
        "product": product,
    }


# ---------- 对外入口 ----------
def recommend(scenario: dict, weather: dict, k: int = 3) -> dict:
    items = store.wardrobe()
    ctx = build_context(scenario, weather)
    pools, gaps = _pools(ctx, items)
    ranked = _rank_outfits(pools, ctx)
    candidates = _diverse(ranked, 8)

    picks, source = _llm_pick(candidates, ctx, scenario, weather) if candidates else (None, "none")
    if picks:
        chosen = [(candidates[i], reason) for i, reason in picks][:k]
        # 模型给的不足 k 套时，用规则排名补齐
        used = {id(o) for o, _ in chosen}
        for o in candidates:
            if len(chosen) >= k:
                break
            if id(o) not in used:
                chosen.append((o, ""))
    else:
        chosen = [(o, "") for o in candidates[:k]]
        source = "rules"

    outfits = []
    for o, reason in chosen:
        outfits.append({
            "items": [it["id"] for it in o["items"]],
            "score": o["score"],
            "tags": _tags(o["items"], ctx, weather),
            "reason": reason or _template_reason(o["items"], ctx, len(outfits)),
            "reason_source": "llm" if reason else "rules",
        })

    gap_cards = [c for c in (_gap_card(g, ctx, items) for g in gaps) if c]
    return {
        "outfits": outfits,
        "gaps": gap_cards,
        "source": source,  # llm / cache / rules
        "context": {
            "temp": ctx["temp"],
            "rain": ctx["rain"],
            "warmth_target": ctx["warmth_target"],
            "min_formality": ctx["min_formality"],
            "candidate_count": len(ranked),
        },
    }
