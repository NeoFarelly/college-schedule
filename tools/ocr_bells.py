import json
import re

import cv2
from rapidocr_onnxruntime import RapidOCR

engine = RapidOCR(det_db_box_thresh=0.3, det_db_unclip_ratio=2.0)
img = cv2.imread("sources/bells-1.png")
img = cv2.resize(img, None, fx=2, fy=2, interpolation=cv2.INTER_CUBIC)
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

out = {"weekday": cols[0], "thursday": cols[1], "saturday": cols[2]}
with open("sources/bells-ocr.json", "w") as f:
    json.dump(out, f, ensure_ascii=False)
print("bells columns:", [len(c) for c in cols])