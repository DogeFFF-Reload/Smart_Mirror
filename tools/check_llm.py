"""检查大模型能不能连上、要多久。

    python tools/check_llm.py

会依次测试：1) 最简单的一句话  2) 一次真实的挑搭配请求。
"""
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
for s in (sys.stdout, sys.stderr):
    try:
        s.reconfigure(encoding="utf-8")
    except Exception:
        pass

from server import config, llm, recommender, store, weather  # noqa: E402

print("接口地址：", config.LLM_BASE_URL)
print("模型：", config.LLM_MODEL_TEXT, "｜ 超时：", config.LLM_TIMEOUT, "秒 ｜ 深度思考：", "开" if config.LLM_ENABLE_THINKING else "关")
if not config.llm_enabled():
    print("× 没有读到 LLM_API_KEY，请检查 .env 文件")
    sys.exit(1)
key = config.LLM_API_KEY
print("key：", key[:6] + "..." + key[-4:])

print("\n[1/2] 发一句话测试 ...")
t = time.time()
result, source = llm.chat_json([{"role": "user", "content": '只输出 JSON：{"ok": true}'}])
print(f"    用时 {time.time() - t:.1f} 秒，来源 {source}，结果 {result}")
if source != "llm":
    print("    × 失败原因：", llm.last_error)
    print("    提示：401/403 多半是 key 不对或地域不对；超时可以把 .env 里 LLM_TIMEOUT 调大，或换 qwen3.7-plus")
    sys.exit(1)

print("\n[2/2] 真实挑搭配测试 ...")
sc = store.current_scenario()
w, _ = weather.get_weather(sc)
t = time.time()
rec = recommender.recommend(sc, w)
print(f"    用时 {time.time() - t:.1f} 秒，来源 {rec['source']}")
names = store.wardrobe_by_id()
for o in rec["outfits"]:
    print("   ", " + ".join(names[i]["name"] for i in o["items"]))
    print("      理由：", o["reason"], f"（{o['reason_source']}）")
print("\n√ 大模型工作正常" if rec["source"] == "llm" else "\n× 挑搭配失败：" + str(llm.last_error))
