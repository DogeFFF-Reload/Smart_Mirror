"""批量处理衣服 / 商品图片：抠图 → 裁到主体 → 统一画布。

用法（需要先 pip install -r requirements-tools.txt，镜子本身不需要）：
    python tools/process_images.py            # 处理全部
    python tools/process_images.py top_02     # 只处理指定 id（可写多个）

输入：
    photos/ai/{id}.png     AI 生成的示例图
    photos/real/{id}.*     实拍图（jpg/png 都行）。同一个 id 有实拍图时优先用实拍
输出：
    web/img/wardrobe/{id}.png   衣柜里的衣服（id 来自 data/wardrobe.json）
    web/img/products/{id}.png   示例商品（id 来自 data/products.json）

为什么要统一画布：界面上衣服是拼在一起显示的，如果每张图主体大小、留白不同，
拼出来会忽大忽小。这里统一成 800×800 透明背景，主体最长边占 88%，居中。
"""

import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image
from rembg import new_session, remove
# scipy 是 rembg 自带的依赖，不用另装
from scipy.ndimage import binary_dilation, binary_erosion, binary_fill_holes, binary_opening

ROOT = Path(__file__).resolve().parent.parent
PHOTOS_AI = ROOT / "photos" / "ai"
PHOTOS_REAL = ROOT / "photos" / "real"
OUT_WARDROBE = ROOT / "web" / "img" / "wardrobe"
OUT_PRODUCTS = ROOT / "web" / "img" / "products"

CANVAS = 800       # 输出画布边长（像素）
FILL = 0.88        # 主体最长边占画布的比例
ALPHA_CUT = 20     # 透明度低于这个值的像素当作背景（去掉抠图留下的淡淡一圈）
BG_WHITE = 240     # RGB 三个通道都 ≥ 这个值，算「白背景」（补洞时用）
WIDE_RATIO = 0.012 # 衣服轮廓里，比「原图边长 × 这个比例」还宽的白色区域才算背景（1254 像素的图约 15 像素）
EDGE_RATIO = 0.003 # 外轮廓保留柔和边缘的宽度（1254 像素的图约 4 像素）

# birefnet-general-lite：实测对「白衣服放在白背景上」、袖子和衣身之间的缝隙
# 都比 u2net / isnet-general-use 抠得准（isnet 会把袖子下面那块白背景当成衣服）
MODEL = "birefnet-general-lite"


def load_ids():
    """从 data/*.json 读出所有 id，以及它该输出到哪个文件夹。"""
    targets = {}
    for name, out_dir in (("wardrobe.json", OUT_WARDROBE), ("products.json", OUT_PRODUCTS)):
        data = json.loads((ROOT / "data" / name).read_text(encoding="utf-8"))
        for item in data["items"]:
            targets[item["id"]] = out_dir
    return targets


def find_source(item_id):
    """实拍优先，其次 AI 图。找不到返回 None。"""
    for folder in (PHOTOS_REAL, PHOTOS_AI):
        for ext in (".png", ".jpg", ".jpeg", ".webp"):
            path = folder / f"{item_id}{ext}"
            if path.exists():
                return path
    return None


def process(src, dst, session):
    img = Image.open(src).convert("RGB")
    # 只要模型算出的「蒙版」（每个像素是不是衣服），颜色用原图的。
    # 不直接用 remove() 抠好的图：它会把判成背景的像素涂黑，补洞后会露出黑块。
    mask = remove(img, session=session, only_mask=True)

    # 把很淡的半透明边缘清掉，否则裁切范围会被一圈看不见的像素撑大
    alpha = np.array(mask.convert("L"))
    alpha[alpha < ALPHA_CUT] = 0

    # 衣服内部一律不透明：抠图模型有时把衣服中间的白色部分（比如条纹衬衫的白条纹）
    # 当成背景，导致衣服中间半透明甚至有洞。衣服是平铺的，外轮廓里面一定是衣服本身，
    # 所以「外轮廓往里缩几个像素」以内全部设成不透明，只在最外一圈保留柔和边缘。
    # 两只鞋之间的空隙和外面连通，不算在轮廓里，不受影响。
    rgb = np.array(img, dtype=np.float32)
    opaque = alpha > 128
    solid = binary_fill_holes(opaque)
    edge_px = max(2, round(min(img.size) * EDGE_RATIO))
    interior = binary_erosion(solid, iterations=edge_px)

    # 例外：袖子贴着衣摆时，袖子和衣身之间会围出一小块真正的白背景，这种不能填。
    # 区分办法看形状：条纹是细长的白条，背景是成片的白。
    # 「开运算」会抹掉比 wide×wide 方块还细的白色区域，剩下的就是成片的白背景；
    # 再往外扩几个像素，把这块背景边上那圈半透明的过渡也一起去掉。
    near_white = rgb.min(axis=2) >= BG_WHITE
    wide = max(5, round(min(img.size) * WIDE_RATIO))
    white_patch = binary_opening(solid & ~opaque & near_white, structure=np.ones((wide, wide)))
    white_patch = binary_dilation(white_patch, iterations=edge_px)
    alpha[interior & ~white_patch] = 255
    alpha[white_patch] = 0

    # 去白边：边缘半透明像素的颜色里混着白色背景，放到深色镜子上会出现一圈亮边。
    # 原图颜色 = 衣服色 × a + 白色 × (1 - a)，反过来解出衣服本来的颜色。
    a = alpha.astype(np.float32)[..., None] / 255
    edge = (a > 0) & (a < 1)
    unmixed = (rgb - 255 * (1 - a)) / np.maximum(a, 1e-3)
    rgb = np.where(edge, np.clip(unmixed, 0, 255), rgb)

    cut = Image.fromarray(np.dstack([rgb, alpha]).astype(np.uint8), "RGBA")
    alpha = cut.getchannel("A")

    box = alpha.getbbox()
    if box is None:
        raise RuntimeError("抠图结果是空的，原图可能有问题")
    subject = cut.crop(box)

    # 按最长边缩放到画布的 FILL 比例，再居中贴到透明画布上
    scale = CANVAS * FILL / max(subject.size)
    new_size = (max(1, round(subject.width * scale)), max(1, round(subject.height * scale)))
    subject = subject.resize(new_size, Image.LANCZOS)

    canvas = Image.new("RGBA", (CANVAS, CANVAS), (0, 0, 0, 0))
    canvas.paste(subject, ((CANVAS - subject.width) // 2, (CANVAS - subject.height) // 2), subject)

    dst.parent.mkdir(parents=True, exist_ok=True)
    canvas.save(dst, optimize=True)


def main():
    targets = load_ids()
    wanted = sys.argv[1:] or list(targets)
    unknown = [i for i in wanted if i not in targets]
    if unknown:
        sys.exit(f"这些 id 不在 data/wardrobe.json 或 data/products.json 里：{unknown}")

    print(f"加载抠图模型 {MODEL}（第一次运行会自动下载，约 200MB）……")
    session = new_session(MODEL)

    missing = []
    for item_id in wanted:
        src = find_source(item_id)
        if src is None:
            missing.append(item_id)
            continue
        dst = targets[item_id] / f"{item_id}.png"
        process(src, dst, session)
        print(f"  {item_id:<10} {src.relative_to(ROOT)} → {dst.relative_to(ROOT)}")

    if missing:
        print(f"\n缺原图：{missing}（放进 photos/ai/ 或 photos/real/ 后重跑）")
    print("完成。")


if __name__ == "__main__":
    main()
