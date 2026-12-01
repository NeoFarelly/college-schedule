import json
import re

import cv2
from rapidocr_onnxruntime import RapidOCR

engine = RapidOCR()
img = cv2.imread("sources/bells-1.png")
result, _ = engine(img)

ranges = []
for box, text, score in result or []:
    clean = re.sub(r"\s+", "", text).replace("–", "-").replace("—", "-")
    m = re.fullmatch(r"(\d{1,2}):?(\d{2})-(\d{1,2}):?(\d{2})", clean)
    if not m:
        continue
    xs = [p[0] for p in box]
    ys = [p[1] for p in box]
    ranges.append({
        "x": sum(xs) / 4,
        "y": sum(ys) / 4,
        "start": f"{int(m.group(1)):02d}:{m.group(2)}",
        "end": f"{int(m.group(3)):02d}:{m.group(4)}",
    })

if len(ranges) < 18:
    print("too few time ranges:", len(ranges))
    raise SystemExit(0)

xs = sorted(r["x"] for r in ranges)
gaps = sorted(((xs[i + 1] - xs[i], i) for i in range(len(xs) - 1)), reverse=True)
cuts = sorted(xs[i] + (xs[i + 1] - xs[i]) / 2 for _, i in gaps[:2])


def column(x):
    if x < cuts[0]:
        return 0
    if x < cuts[1]:
        return 1
    return 2


rows = []
for r in sorted(ranges, key=lambda r: r["y"]):
    if rows and r["y"] - rows[-1][-1]["y"] < 60:
        rows[-1].append(r)
    else:
        rows.append([r])

cols = [[], [], []]
for row in rows:
    by_col = {}
    for r in row:
        by_col[column(r["x"])] = r
    if 0 not in by_col:
        continue
    for c in range(3):
        if c in by_col:
            cols[c].append({"start": by_col[c]["start"], "end": by_col[c]["end"]})

def mins(s):
    h, m = s.split(":")
    return int(h) * 60 + int(m)


def fmt(v):
    return f"{v // 60:02d}:{v % 60:02d}"


def repair(col):
    if len(col) < 6:
        return col
    dur = sorted(mins(r["end"]) - mins(r["start"]) for r in col)[len(col) // 2]
    breaks = sorted({
        mins(col[i + 1]["start"]) - mins(col[i]["end"])
        for i in range(len(col) - 1)
        if 0 < mins(col[i + 1]["start"]) - mins(col[i]["end"]) <= 45
    })
    if not breaks or dur <= 0:
        return col
    out = [col[0]]
    for nxt in col[1:]:
        prev = out[-1]
        gap = mins(nxt["start"]) - mins(prev["end"])
        if gap in breaks:
            out.append(nxt)
            continue
        placed = False
        for k in (1, 2):
            rem = gap - dur * k
            if rem <= 0:
                continue
            combos = [[]]
            for _ in range(k + 1):
                combos = [c + [b] for c in combos for b in breaks]
            for combo in combos:
                if sum(combo) != rem:
                    continue
                cur = mins(prev["end"])
                rows = []
                for i in range(k):
                    cur += combo[i]
                    start = cur
                    cur += dur
                    rows.append({"start": fmt(start), "end": fmt(cur)})
                if cur + combo[k] == mins(nxt["start"]):
                    out.extend(rows)
                    placed = True
                    break
            if placed:
                break
        out.append(nxt)
    return out


cols = [repair(c) for c in cols]
out = {"weekday": cols[0], "thursday": cols[1], "saturday": cols[2]}
with open("sources/bells-ocr.json", "w") as f:
    json.dump(out, f, ensure_ascii=False)
print("bells columns:", [len(c) for c in cols])