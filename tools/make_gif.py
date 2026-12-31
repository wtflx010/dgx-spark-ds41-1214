#!/usr/bin/env python3
"""make_gif.py: render the animated README demo GIF (English / Chinese) for spark-tp4.

Uses the same numbers and visual language as tools/make_art.py. Frames are rendered
with Pillow and encoded to a compact GIF with ffmpeg (palettegen / paletteuse).

  /usr/bin/python3 tools/make_gif.py assets/numbers.json assets/demo.gif
  /usr/bin/python3 tools/make_gif.py assets/numbers.json assets/zh/demo.gif --zh
"""
import argparse
import json
import math
import os
import shutil
import subprocess
import tempfile
from PIL import Image, ImageDraw, ImageFont

MENLO = "/System/Library/Fonts/Menlo.ttc"
S = 2  # supersampling scale, downsampled to 920x480
LW, LH = 920, 480
FPS = 10
ZH = False

BG = (5, 5, 7)
CARD_BG = (11, 12, 16)
GRID = (34, 38, 48)
FRAME = (58, 62, 74)
WHITE = (248, 250, 252)
LIGHT = (214, 219, 228)
GRAY = (154, 160, 172)
GOLD = (245, 158, 11)
EMERALD = (34, 197, 94)
CYAN = (56, 189, 248)
VIOLET = (192, 132, 252)
ROSE = (251, 113, 133)
CMAP = {"gold": GOLD, "emerald": EMERALD, "cyan": CYAN, "violet": VIOLET, "rose": ROSE}


def tr(en, zh):
    return zh if ZH else en


def fm(size, bold=False, text=""):
    if any("\u3400" <= c <= "\u9fff" for c in text):
        weight = "Medium" if bold else "Light"
        return ImageFont.truetype(f"/System/Library/Fonts/STHeiti {weight}.ttc",
                                  int(round(size * S)), index=1)
    return ImageFont.truetype(MENLO, int(round(size * S)), index=1 if bold else 0)


def ease(t):
    t = max(0.0, min(1.0, t))
    return 1 - (1 - t) ** 3


def mix(a, b, t):
    t = max(0.0, min(1.0, t))
    return tuple(int(round(a[i] + (b[i] - a[i]) * t)) for i in range(3))


def text(d, x, y, s, size, color, bold=False, anchor="la"):
    face = fm(size, bold, s)
    d.text((x * S, y * S), s, font=face, fill=color, anchor=anchor)


def center(d, y, s, size, color, bold=False, x=LW / 2, anchor="ma"):
    text(d, x, y, s, size, color, bold, anchor)


def rtext(d, x, y, s, size, color, bold=False):
    text(d, x, y, s, size, color, bold, anchor="ra")


def bolt(d, cx, cy, h, color=GOLD):
    pts = [
        (cx + 0.14 * h, cy - 0.50 * h),
        (cx - 0.34 * h, cy + 0.06 * h),
        (cx - 0.02 * h, cy + 0.06 * h),
        (cx - 0.14 * h, cy + 0.50 * h),
        (cx + 0.34 * h, cy - 0.06 * h),
        (cx + 0.02 * h, cy - 0.06 * h),
    ]
    d.polygon([(x * S, y * S) for x, y in pts], fill=color)


def panel(title, subtitle, right=None, right_color=GOLD):
    im = Image.new("RGB", (LW * S, LH * S), BG)
    d = ImageDraw.Draw(im)
    d.rounded_rectangle([10 * S, 10 * S, (LW - 10) * S, (LH - 10) * S],
                        radius=14 * S, fill=CARD_BG, outline=FRAME, width=S)
    bolt(d, 44, 44, 28)
    text(d, 68, 26, title, 21, WHITE, bold=True)
    if right:
        rtext(d, LW - 30, 32, right, 14, right_color, bold=True)
    if subtitle:
        text(d, 68, 58, subtitle, 12.5, GRAY)
    return im, d


def footer(d, s, color=GRAY):
    center(d, LH - 40, s, 11.5, color)


def fmt_like(sample, value):
    decimals = len(sample.split(".")[1]) if "." in sample else 0
    return f"{value:,.{decimals}f}"


def parse_num(s):
    return float(s.replace(",", ""))


def finish(im):
    return im.resize((LW, LH), Image.Resampling.LANCZOS)


# ---------------------------------------------------------------- scenes

def scene_banner(nums, frames):
    b = nums["banner"]
    if ZH:
        b = {**b, **nums.get("banner_zh", {})}
    n = frames
    for i in range(n):
        p_title = ease(i / 4)
        p_sub = ease((i - 2) / 4)
        p_stats = ease((i - 3) / (n - 4))
        im = Image.new("RGB", (LW * S, LH * S), BG)
        d = ImageDraw.Draw(im)
        d.rounded_rectangle([10 * S, 10 * S, (LW - 10) * S, (LH - 10) * S],
                            radius=14 * S, fill=CARD_BG, outline=FRAME, width=S)
        brand = "spark-tp4"
        face = fm(58, True)
        tw = d.textlength(brand, font=face) / S
        left = (LW - tw - 52) / 2
        bolt(d, left + 16, 116, 52, mix(CARD_BG, GOLD, p_title))
        text(d, left + 52, 84, brand, 58, mix(CARD_BG, WHITE, p_title), bold=True)
        center(d, 166, b["subtitle"], 14.5, mix(CARD_BG, LIGHT, p_sub))
        stats = b["stats"]
        colw = (LW - 80) / len(stats)
        for k, (big, small) in enumerate(stats):
            cx = 40 + colw * (k + 0.5)
            val = parse_num(big) * p_stats
            center(d, 232, fmt_like(big, val), 31, mix(CARD_BG, WHITE, p_stats), bold=True, x=cx)
            center(d, 280, small, 12, mix(CARD_BG, GRAY, p_stats), x=cx)
            if k:
                x = 40 + colw * k
                d.line([x * S, 236 * S, x * S, 296 * S], fill=mix(CARD_BG, FRAME, p_stats), width=S)
        footer(d, tr("v1.0.0  ·  reference 4-node DGX Spark cluster  ·  256 tokens per stream  ·  T=0",
                     "v1.0.0  ·  参考 4 机 DGX Spark 集群  ·  每路 256 token  ·  T=0"),
               mix(CARD_BG, GRAY, p_sub))
        frames_out.append(finish(im))


def scene_decode(nums, frames):
    cfg = nums["decode_peak"]
    if ZH:
        cfg = {**cfg, **nums.get("decode_peak_zh", {})}
    rows = cfg["rows"]
    vmax = max(r[1] for r in rows)
    n = frames
    for i in range(n):
        p = ease(i / (n - 4))
        im, d = panel(tr("Aggregate decode throughput  ·  16 streams", "16 路并发解码吞吐量"),
                      tr("256 tokens per stream  ·  Temperature 0  ·  Start context 0",
                         "每路生成 256 个 token  ·  温度 0  ·  起始上下文 0"),
                      tr("tok/s", "tok/s"))
        bx0, bx1 = 250, 640
        y = 122
        for lab, v, detail, cname in rows:
            col = CMAP.get(cname, GOLD)
            text(d, 42, y, lab, 16, WHITE, bold=True)
            text(d, 42, y + 23, detail, 11.5, mix(CARD_BG, GRAY, p))
            d.rounded_rectangle([bx0 * S, (y + 4) * S, bx1 * S, (y + 28) * S], radius=4 * S, fill=(22, 25, 34))
            bw = max(6, (bx1 - bx0) * (v / vmax) * p)
            d.rounded_rectangle([bx0 * S, (y + 4) * S, (bx0 + bw) * S, (y + 28) * S], radius=4 * S, fill=col)
            rtext(d, 790, y + 2, f"{v * p:,.1f}", 20, mix(CARD_BG, col, p), bold=True)
            text(d, 806, y + 9, tr("tok/s", "tok/s"), 11, mix(CARD_BG, GRAY, p))
            y += 68
        footer(d, cfg["note"])
        frames_out.append(finish(im))


def scene_prefill(nums, frames):
    cfg = nums["prefill_1m"]
    labels, tokens, ttft, tps = cfg["labels"], cfg["tokens"], cfg["ttft_s"], cfg["e2e_tps"]
    n = frames
    px0, px1, py0, py1 = 88, 860, 148, 356
    ymin, ymax = 12000.0, 20000.0
    ystep = 2000

    def y_of(v):
        return py1 - (py1 - py0) * (v - ymin) / (ymax - ymin)

    for i in range(n):
        prog = ease(i / (n - 5)) * (len(labels) - 1)
        cur = min(int(prog), len(labels) - 1)
        im, d = panel(tr("Cold prefill  ·  4K → 960K prompt tokens", "冷预填充  ·  4K → 960K 输入 token"),
                      tr("Uncached prompt tokens ÷ time to first token  ·  all fixed overhead included",
                         "未缓存输入 token 数 ÷ 首字耗时  ·  保留全部固定开销"),
                      tr("tok/s", "tok/s"))
        for k in range(int(ymin), int(ymax) + 1, ystep):
            yy = y_of(k)
            d.line([px0 * S, yy * S, px1 * S, yy * S], fill=GRID if k > ymin else FRAME, width=S)
            rtext(d, px0 - 8, yy - 7, f"{k:,}", 11, GRAY)
        spacing = (px1 - px0) / (len(labels) - 1)
        pts = [(px0 + spacing * j, y_of(tps[j])) for j in range(len(labels))]
        # revealed polyline (with fractional head)
        j0 = min(cur, len(labels) - 1)
        seg = [(px0 + spacing * j, y_of(tps[j])) for j in range(j0 + 1)]
        if j0 < len(labels) - 1:
            frac = prog - j0
            x = pts[j0][0] + spacing * frac
            y = pts[j0][1] + (pts[j0 + 1][1] - pts[j0][1]) * frac
            seg.append((x, y))
        if len(seg) >= 2:
            d.line([(x * S, y * S) for x, y in seg], fill=GOLD, width=4 * S, joint="curve")
        for j in range(j0 + 1):
            x, y = pts[j]
            r = 5.5 * S
            d.ellipse([x * S - r, y * S - r, x * S + r, y * S + r], fill=GOLD, outline=BG, width=2 * S)
            if j in (0, 2, 5, 8):
                lbl = f"{tps[j]:,.0f}"
                if j == 0:
                    text(d, x + 8, y - 34, lbl, 12, WHITE, bold=True)
                else:
                    center(d, y - 26, lbl, 12, WHITE, bold=True, x=x)
            center(d, py1 + 10, labels[j], 12.5, WHITE, bold=True, x=x)
            ts = f"{ttft[j] * 1000:.0f} ms" if ttft[j] < 1 else f"{ttft[j]:.1f} s"
            center(d, py1 + 29, ts, 11.5, CYAN, x=x)
        # headline for the current point
        j = min(int(prog + 0.001), len(labels) - 1)
        ts = f"{ttft[j] * 1000:.0f} ms" if ttft[j] < 1 else f"{ttft[j]:.1f} s"
        head = f"{labels[j]}  ·  {tps[j]:,.0f} tok/s  ·  {tr('TTFT', '首字')} {ts}"
        rtext(d, LW - 30, 88, head, 13.5, GOLD, bold=True)
        footer(d, tr(f"Last point: {tokens[-1]:,} prompt tokens  ·  reference 4-node cluster  ·  T=0",
                     f"末点实际输入 {tokens[-1]:,} 个 token  ·  参考 4 机集群  ·  T=0"))
        frames_out.append(finish(im))


def scene_outro(nums, frames):
    n = frames
    for i in range(n):
        p = ease(i / (n - 3))
        im = Image.new("RGB", (LW * S, LH * S), BG)
        d = ImageDraw.Draw(im)
        d.rounded_rectangle([10 * S, 10 * S, (LW - 10) * S, (LH - 10) * S],
                            radius=14 * S, fill=CARD_BG, outline=FRAME, width=S)
        brand = "spark-tp4"
        face = fm(56, True)
        tw = d.textlength(brand, font=face) / S
        left = (LW - tw - 50) / 2
        bolt(d, left + 16, 112, 50)
        text(d, left + 50, 82, brand, 56, WHITE, bold=True)
        center(d, 170, tr("4× DGX Spark  ·  TP=4  ·  switchless 200G ring",
                          "4 台 DGX Spark  ·  TP=4  ·  无交换机 200G 环网"),
               15, mix(CARD_BG, LIGHT, p))
        center(d, 200, tr("DeepSeek-V4.1-Flash-1214  ·  16 × 1M context  ·  MIT License",
                          "DeepSeek-V4.1-Flash-1214  ·  16 × 1M 上下文  ·  MIT 许可"),
               15, mix(CARD_BG, LIGHT, p))
        center(d, 268, "github.com/wtflx010/dgx-spark-ds41-1214", 18,
               mix(CARD_BG, WHITE, p), bold=True)
        center(d, 322, tr("★ Star on GitHub if this project helps", "★ 如果这个项目对你有帮助，欢迎点个 Star"),
               15, mix(CARD_BG, GOLD, p), bold=True)
        frames_out.append(finish(im))


def main():
    global ZH
    ap = argparse.ArgumentParser(description="Render the spark-tp4 README demo GIF")
    ap.add_argument("numbers", type=argparse.FileType("r", encoding="utf-8"))
    ap.add_argument("output")
    ap.add_argument("--zh", action="store_true", help="Use Simplified Chinese labels")
    ap.add_argument("--frames-dir", help="Also write PNG frames to this directory")
    args = ap.parse_args()
    ZH = args.zh
    nums = json.load(args.numbers)

    global frames_out
    frames_out = []
    scene_banner(nums, 14)
    scene_decode(nums, 20)
    scene_prefill(nums, 24)
    scene_outro(nums, 12)

    tmp = tempfile.mkdtemp(prefix="spark-tp4_gif_")
    try:
        for i, im in enumerate(frames_out):
            im.save(os.path.join(tmp, f"f_{i:03d}.png"))
        if args.frames_dir:
            os.makedirs(args.frames_dir, exist_ok=True)
            for i, im in enumerate(frames_out):
                im.save(os.path.join(args.frames_dir, f"f_{i:03d}.png"))
        os.makedirs(os.path.dirname(os.path.abspath(args.output)), exist_ok=True)
        vf = ("split[s0][s1];[s0]palettegen=max_colors=128:stats_mode=diff[p];"
              "[s1][p]paletteuse=dither=none:diff_mode=rectangle")
        cmd = ["ffmpeg", "-y", "-loglevel", "error", "-framerate", str(FPS),
               "-i", os.path.join(tmp, "f_%03d.png"),
               "-vf", vf, "-loop", "0", args.output]
        subprocess.run(cmd, check=True)
        print("ok:", args.output, os.path.getsize(args.output), "bytes,", len(frames_out), "frames")
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


frames_out = []

if __name__ == "__main__":
    main()
