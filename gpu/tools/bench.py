"""Measure the live LivePad endpoint and run the 10-sketch test. Runs on the Mac.

  python3 bench.py cold                one warmup job on a cold endpoint: queue + boot + load times
  python3 bench.py warm                single-option latency x5, a 3-option round (3 jobs), refine 4/8/16 steps, inpaint crop
  python3 bench.py sketches            10 synthetic sketches x 3 options -> docs/reports/shots/c-XX-*.jpg + sheets
  python3 bench.py ping                round trip of a tiny warmup job on a warm worker (provider overhead)

Results append to docs/reports/shots/c-bench.jsonl. Key: ~/.config/livepad/runpod.env. Endpoint: gpu/deployed.json.
"""
import base64
import io
import json
import os
import sys
import threading
import time
import urllib.request

from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(os.path.dirname(HERE))
SHOTS = os.path.join(REPO, "docs", "reports", "shots")
STATE = json.load(open(os.path.join(os.path.dirname(HERE), "deployed.json")))
EP = STATE["endpointId"]
BASE = f"https://api.runpod.ai/v2/{EP}"


def key():
    for line in open(os.path.expanduser("~/.config/livepad/runpod.env")):
        if line.startswith("RUNPOD_API_KEY="):
            return line.split("=", 1)[1].strip()


KEY = key()


def call(path, body=None, timeout=120):
    req = urllib.request.Request(
        BASE + path,
        data=None if body is None else json.dumps(body).encode(),
        method="GET" if body is None else "POST",
        headers={"authorization": f"Bearer {KEY}", "content-type": "application/json", "user-agent": "livepad-bench"},
    )
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.load(r)


def log(rec):
    rec["at"] = time.strftime("%Y-%m-%dT%H:%M:%S")
    with open(os.path.join(SHOTS, "c-bench.jsonl"), "a") as f:
        f.write(json.dumps(rec) + "\n")
    print(json.dumps({k: v for k, v in rec.items() if k != "images"}))


def run_async(inp, poll=0.25, limit=900):
    t0 = time.time()
    st = call("/run", {"input": inp})
    jid = st["id"]
    while st.get("status") not in ("COMPLETED", "FAILED", "CANCELLED", "TIMED_OUT"):
        if time.time() - t0 > limit:
            raise SystemExit(f"timeout {jid} {st.get('status')}")
        time.sleep(poll)
        st = call(f"/status/{jid}")
    st["wall_ms"] = int((time.time() - t0) * 1000)
    return st


def run_sync(inp):
    t0 = time.time()
    st = call("/runsync?wait=60000", {"input": inp})
    while st.get("status") not in ("COMPLETED", "FAILED", "CANCELLED", "TIMED_OUT"):
        time.sleep(0.1)
        st = call(f"/status/{st['id']}")
    st["wall_ms"] = int((time.time() - t0) * 1000)
    return st


def summary(st, what, **extra):
    out = st.get("output") or {}
    rec = {
        "what": what,
        "status": st.get("status"),
        "wall_ms": st.get("wall_ms"),
        "delay_ms": st.get("delayTime"),
        "exec_ms": st.get("executionTime"),
        "gpu": out.get("gpu"),
        "first_job_on_worker": out.get("first_job_on_worker"),
        "load_ms": out.get("load_ms"),
        "copy_ms": out.get("copy_ms"),
        "boot_s": out.get("boot_s"),
        "worker_ms": out.get("timings_ms"),
        "peak_vram_gb": out.get("peak_vram_gb"),
        "error": st.get("error") or out.get("error"),
        **extra,
    }
    log(rec)
    return out


def jpeg_b64(path_or_img, long_side=768, q=85):
    img = Image.open(path_or_img) if isinstance(path_or_img, str) else path_or_img
    img = img.convert("RGB")
    s = long_side / max(img.size)
    if s < 1:
        img = img.resize((round(img.width * s), round(img.height * s)), Image.LANCZOS)
    buf = io.BytesIO()
    img.save(buf, "JPEG", quality=q)
    return base64.b64encode(buf.getvalue()).decode()


def save(b64, name):
    p = os.path.join(SHOTS, name)
    with open(p, "wb") as f:
        f.write(base64.b64decode(b64))
    return p


def sketches():
    return json.load(open(os.path.join(SHOTS, "c-sketches.json")))


def cmd_cold():
    st = run_async({"mode": "warmup"}, poll=0.5)
    summary(st, "cold-warmup")


def cmd_ping():
    for i in range(3):
        summary(run_sync({"mode": "warmup"}), "warm-ping")


def cmd_warm():
    sk = sketches()[0]
    img = jpeg_b64(os.path.join(SHOTS, sk["file"]))
    for i in range(5):
        st = run_sync({"mode": "generate", "prompt": sk["prompt"], "images": [img], "seed": 100 + i})
        summary(st, "warm-1-option-768", payload_kb=len(img) * 3 // 4096, out_kb=len((st.get("output") or {}).get("images", [""])[0]) * 3 // 4096)
    # 3-option round: 3 jobs submitted together, each its own runsync; record when each arrives
    t0 = time.time()
    arrivals = []
    def one(seed):
        st = run_sync({"mode": "generate", "prompt": sk["prompt"], "images": [img], "seed": seed})
        arrivals.append(int((time.time() - t0) * 1000))
    ts = [threading.Thread(target=one, args=(200 + i,)) for i in range(3)]
    [t.start() for t in ts]
    [t.join() for t in ts]
    log({"what": "warm-3-option-round", "arrivals_ms": sorted(arrivals)})
    g = run_sync({"mode": "generate", "prompt": sk["prompt"], "images": [img], "seed": 7})
    opt = g["output"]["images"][0]
    save(opt, "c-refine-src.jpg")
    for steps in (4, 8, 16):
        st = run_sync({"mode": "refine", "prompt": sk["prompt"] + " Polished, high detail.", "images": [opt, img], "steps": steps, "seed": 7})
        summary(st, f"refine-1280-{steps}-steps")
        if st.get("status") == "COMPLETED":
            save(st["output"]["images"][0], f"c-refine-{steps}steps.jpg")
    crop = Image.open(io.BytesIO(base64.b64decode(opt))).crop((260, 120, 644, 504))
    st = run_sync({"mode": "inpaint", "prompt": "Replace the hero photo with a photo of a red sports car.", "image": jpeg_b64(crop, 1024, 90), "seed": 3})
    summary(st, "inpaint-crop-384")


def cmd_sketches():
    sheet_rows = []
    for sk in sketches():
        img = jpeg_b64(os.path.join(SHOTS, sk["file"]))
        row = [Image.open(os.path.join(SHOTS, sk["file"])).convert("RGB").resize((256, 256))]
        for k in range(3):
            st = run_sync({"mode": "generate", "prompt": sk["prompt"], "images": [img], "seed": 1000 + k})
            summary(st, "sketch-option", sketch=sk["name"], k=k)
            if st.get("status") == "COMPLETED":
                p = save(st["output"]["images"][0], f"c-{sk['id']:02d}-{sk['name']}-opt{k + 1}.jpg")
                row.append(Image.open(p).convert("RGB").resize((256, 256)))
        sheet_rows.append(row)
    # two contact sheets of 5 rows each: sketch | option 1 | option 2 | option 3
    for half in (0, 1):
        rows = sheet_rows[half * 5:(half + 1) * 5]
        sheet = Image.new("RGB", (4 * 260, len(rows) * 260), "white")
        for r, row in enumerate(rows):
            for c, im in enumerate(row):
                sheet.paste(im, (c * 260, r * 260))
        sheet.save(os.path.join(SHOTS, f"c-sheet-{half + 1}.jpg"), quality=85)


if __name__ == "__main__":
    {"cold": cmd_cold, "warm": cmd_warm, "sketches": cmd_sketches, "ping": cmd_ping}[sys.argv[1]]()
