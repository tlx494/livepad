"""LivePad RunPod serverless worker: FLUX.2 [klein] 4B via diffusers.

Modes (job input `mode`):
  generate  low-fi options (one per job by default, so options arrive one at a time) from a prompt plus reference images (the sketch first,
            then the picked underlay / a reference render). Defaults: 768 px long side, 4 steps, JPEG.
  refine    one higher-resolution render of a chosen option (reference images: the option, then
            the sketch). Defaults: 1280 px long side, 4 steps, JPEG q95.
  inpaint   edit a crop. Normal path: the server sends the crop around the Examine mask (JPEG), gets
            the edited crop back (JPEG) and composites it inside the mask itself. With `mask` the
            worker crops and composites (PNG out, pixels outside the mask identical).
  warmup    load the model and return; the server sends it when a session starts drawing.

The model loads at import, before the worker takes jobs, so the first job's latency is the
cold start. Paths assume the network volume at /runpod-volume (serverless) and the venv
built by gpu/setup_volume.sh.
"""
from __future__ import annotations

import os
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import imaging  # noqa: E402

T_IMPORT = time.time()
MODEL_DIR = os.environ.get("LIVEPAD_MODEL_DIR", "/runpod-volume/livepad/models/FLUX.2-klein-4B")
LOCAL_DIR = "/tmp/lpmodel"


def container_age_s() -> float:
    """Seconds since PID 1 started (the container's start: bash execs into this python as PID 1)."""
    try:
        ticks = os.sysconf("SC_CLK_TCK")
        with open("/proc/1/stat") as f:
            start = int(f.read().rsplit(")", 1)[1].split()[19]) / ticks
        with open("/proc/uptime") as f:
            up = float(f.read().split()[0])
        return round(up - start, 2)
    except Exception:  # noqa: BLE001
        return -1.0


PRE_PYTHON_S = container_age_s()  # container start -> this line: venv unpack, app unpack, python start


def _start_copy():
    """Start copying the weights to local disk now, before the slow torch / diffusers imports, so
    the two overlap (round 2: the copy is about 17 s of a 25-30 s boot)."""
    import threading

    box = {}

    def run():
        t0 = time.time()
        try:
            box["dir"] = copy_local(MODEL_DIR, LOCAL_DIR)
        except Exception as e:  # noqa: BLE001
            box["error"] = e
        box["ms"] = int((time.time() - t0) * 1000)

    th = threading.Thread(target=run, daemon=True)
    th.start()
    return th, box


def copy_local(src: str, dst: str) -> str:
    """Copy the weights from the network volume to local disk with parallel sequential reads.
    Loading straight off the volume (mmap, random reads) took 55 s; copy + local load is faster."""
    import shutil
    from concurrent.futures import ThreadPoolExecutor

    jobs = []
    for root, _dirs, files in os.walk(src):
        for f in files:
            s = os.path.join(root, f)
            d = os.path.join(dst, os.path.relpath(s, src))
            os.makedirs(os.path.dirname(d), exist_ok=True)
            jobs.append((s, d))
    # largest files first so the long ones start early
    jobs.sort(key=lambda sd: -os.path.getsize(sd[0]))
    with ThreadPoolExecutor(max_workers=8) as ex:
        list(ex.map(lambda sd: shutil.copyfile(*sd), jobs))
    return dst


COPY = _start_copy() if os.environ.get("LIVEPAD_COPY_LOCAL", "1") == "1" and __name__ == "__main__" else None

import torch  # noqa: E402
from PIL import Image  # noqa: E402

T_TORCH = time.time()
MAX_N = 4
VERSION = "livepad-klein-2"

DEFAULTS = {
    # ref_long_side: reference images are downscaled to this before encoding. The pipeline would
    # otherwise encode them at up to 1 MP, which doubles the token count and the latency.
    "generate": {"long_side": 768, "ref_long_side": 512, "steps": 4, "format": "jpeg", "quality": 85, "n": 1},
    "refine": {"long_side": 1280, "ref_long_side": 768, "steps": 4, "format": "jpeg", "quality": 95, "n": 1},
    "inpaint": {"long_side": 1024, "ref_long_side": 512, "steps": 4, "format": "jpeg", "quality": 90, "n": 1},
}

PIPE = None
LOAD_MS = 0
GPU = ""
COPY_MS = 0
FIRST_JOB = True


BOOT = {}


def load() -> None:
    global PIPE, LOAD_MS, GPU, COPY_MS
    from diffusers import Flux2KleinPipeline

    t0 = time.time()
    BOOT["imports_s"] = round(t0 - T_IMPORT, 2)
    model_dir = MODEL_DIR
    if COPY is not None:
        th, box = COPY
        th.join()
        if "error" in box:
            raise box["error"]
        model_dir = box["dir"]
        COPY_MS = box["ms"]
        BOOT["copy_wait_s"] = round(time.time() - t0, 2)
        print(f"[livepad] weights copied to local disk in {COPY_MS} ms (waited {BOOT['copy_wait_s']} s after imports)", flush=True)
    t1 = time.time()
    torch.backends.cuda.matmul.allow_tf32 = True
    pipe = Flux2KleinPipeline.from_pretrained(model_dir, dtype=torch.bfloat16)
    pipe.to("cuda")
    pipe.set_progress_bar_config(disable=True)
    try:
        pipe.vae.enable_tiling()  # 1280 px refine decode otherwise brushes the 24 GB limit
    except Exception as e:  # noqa: BLE001
        print(f"[livepad] vae tiling unavailable: {e}", flush=True)
    PIPE = pipe
    GPU = torch.cuda.get_device_name(0)
    LOAD_MS = int((time.time() - t0) * 1000)
    BOOT["load_s"] = round(time.time() - t1, 2)
    BOOT["pre_python_s"] = PRE_PYTHON_S
    BOOT["torch_import_s"] = round(T_TORCH - T_IMPORT, 2)
    print(f"[livepad] model loaded in {LOAD_MS} ms (imports {int((t0 - T_IMPORT) * 1000)} ms)", flush=True)


def _run(prompt, refs, width, height, steps, n, seed, guidance=1.0):
    gens = [torch.Generator(device="cuda").manual_seed(seed + i) for i in range(n)]
    kwargs = dict(
        prompt=prompt,
        height=height,
        width=width,
        num_inference_steps=steps,
        guidance_scale=guidance,
        num_images_per_prompt=n,
        generator=gens,
    )
    if refs:
        kwargs["image"] = refs
    with torch.inference_mode():
        return PIPE(**kwargs).images


def _run_batch(batch, refs, width, height, steps, guidance, how="forward"):
    """One image per (prompt, seed). "forward": one pipeline call with a list of prompts and one
    generator per prompt; falls back to "loop" if the pipeline refuses the batch."""
    if how == "forward":
        try:
            gens = [torch.Generator(device="cuda").manual_seed(sd) for _p, sd in batch]
            kwargs = dict(prompt=[p for p, _sd in batch], height=height, width=width, num_inference_steps=steps,
                          guidance_scale=guidance, num_images_per_prompt=1, generator=gens)
            if refs:
                kwargs["image"] = refs
            with torch.inference_mode():
                imgs = PIPE(**kwargs).images
            if len(imgs) == len(batch):
                return imgs, "forward"
        except Exception as e:  # noqa: BLE001
            print(f"[livepad] batched forward failed, looping: {type(e).__name__}: {e}", flush=True)
    return [_run(p, refs, width, height, steps, 1, sd, guidance)[0] for p, sd in batch], "loop"


def _int(inp, key, default, lo, hi):
    v = inp.get(key, default)
    try:
        v = int(v)
    except (TypeError, ValueError):
        raise ValueError(f"{key} must be an integer")
    return max(lo, min(hi, v))


def handle(job):
    global FIRST_JOB
    inp = job.get("input") or {}
    mode = inp.get("mode", "generate")
    first, FIRST_JOB = FIRST_JOB, False
    t0 = time.time()
    meta = {"version": VERSION, "gpu": GPU, "mode": mode, "first_job_on_worker": first, "load_ms": LOAD_MS if first else 0, "copy_ms": COPY_MS if first else 0, "boot_s": round(time.time() - T_IMPORT, 1) if first else 0}
    if first:
        # container start -> first job, by phase; a FlashBoot resume shows a tiny gap here
        meta["boot"] = {**BOOT, "container_age_s": container_age_s()}
    if mode == "warmup":
        return {**meta, "ok": True}
    if mode not in DEFAULTS:
        return {"error": f"unknown mode {mode}"}
    d = DEFAULTS[mode]
    prompt = str(inp.get("prompt") or "").strip()
    batch = None
    try:
        batch = imaging.batch_specs(inp.get("prompts"), inp.get("seeds"), MAX_N) if mode == "generate" else None
    except ValueError as e:
        return {"error": str(e)}
    if batch:
        prompt = batch[0][0]
    if not prompt:
        return {"error": "prompt is required"}
    seeds_out = None
    n = _int(inp, "n", d["n"], 1, MAX_N)
    steps = _int(inp, "steps", d["steps"], 1, 50)
    long_side = _int(inp, "long_side", d["long_side"], 256, 2048)
    seed = _int(inp, "seed", int(time.time() * 1000) % 2_000_000_000, 0, 2_000_000_000)
    fmt = inp.get("format", d["format"])
    quality = _int(inp, "quality", d["quality"], 30, 100)
    guidance = float(inp.get("guidance", 1.0))

    ref_long = _int(inp, "ref_long_side", d["ref_long_side"], 128, 1024)
    refs = [imaging.shrink_to(imaging.to_rgb_on_white(imaging.decode_image(b)), ref_long) for b in (inp.get("images") or [])][:4]
    t_dec = time.time()

    if mode in ("generate", "refine"):
        if inp.get("width") and inp.get("height"):
            width = imaging.round_to(int(inp["width"]))
            height = imaging.round_to(int(inp["height"]))
        elif refs:
            width, height = imaging.fit_size(refs[0].width, refs[0].height, long_side)
        else:
            width, height = imaging.fit_size(1, 1, long_side)
        extra = {}
        if batch:
            # Several slots in one job: one forward pass with a batch of prompts ("forward"), or the
            # prompts one after another in this job ("loop"); either saves the per-job round trips.
            images, how = _run_batch(batch, refs, width, height, steps, guidance, inp.get("batch_mode", "forward"))
            seeds_out = [b[1] for b in batch]
            extra = {"batch": how}
        else:
            images = _run(prompt, refs, width, height, steps, n, seed, guidance)
        t_inf = time.time()
        out = [imaging.encode_image(im, fmt, quality) for im in images]
    else:  # inpaint
        if not inp.get("image"):
            return {"error": "inpaint needs image"}
        base = imaging.to_rgb_on_white(imaging.decode_image(inp["image"]))
        extra = {}
        if inp.get("mask"):
            # Full image + mask: crop, edit, composite here, PNG out (pixel-identical outside the mask).
            binm = imaging.binarize(imaging.decode_image(inp["mask"]), base.size)
            bbox = imaging.mask_bbox(binm)
            if bbox is None:
                return {"error": "mask is empty"}
            box = imaging.crop_box(bbox, base.size, float(inp.get("pad_frac", 0.35)), _int(inp, "min_crop", 384, 64, 4096))
            crop = base.crop(box)
        else:
            # The server already cropped around the mask and composites the result itself
            # (server/src/providers/runpod-composite.ts), so only the crop travels, as JPEG.
            binm, box, crop = None, None, base
        width, height = imaging.fit_size(crop.width, crop.height, long_side)
        crop_in = crop.resize((width, height), Image.LANCZOS)
        patches = _run(prompt, [crop_in] + refs[:3], width, height, steps, n, seed, guidance)
        t_inf = time.time()
        if binm is not None:
            feather = _int(inp, "feather", 8, 0, 64)
            results = [imaging.composite_patch(base, p, box, binm, feather) for p in patches]
            leaks = [imaging.count_changed_outside(base, r, binm) for r in results] if inp.get("verify") else None
            out = [imaging.encode_image(r, "png") for r in results]
            extra = {"crop_box": list(box), "outside_mask_changed_px": leaks}
            fmt = "png"
            width, height = base.size
        else:
            results = [p.resize(crop.size, Image.LANCZOS) for p in patches]
            out = [imaging.encode_image(r, fmt, quality) for r in results]
            width, height = crop.size
    t_enc = time.time()
    return {
        **meta,
        **extra,
        "images": out,
        "format": fmt,
        "seeds": seeds_out or [seed + i for i in range(len(out))],
        "width": width,
        "height": height,
        "steps": steps,
        "peak_vram_gb": round(torch.cuda.max_memory_allocated() / 1e9, 1),
        "timings_ms": {
            "decode": int((t_dec - t0) * 1000),
            "infer": int((t_inf - t_dec) * 1000),
            "encode": int((t_enc - t_inf) * 1000),
            "total": int((t_enc - t0) * 1000),
        },
    }


def json_boot():
    import json

    return json.dumps(BOOT)


def safe_handle(job):
    try:
        return handle(job)
    except Exception as e:  # report instead of crashing the worker
        import traceback

        traceback.print_exc()
        return {"error": f"{type(e).__name__}: {e}"}


if __name__ == "__main__":
    load()
    print(f"[livepad] boot phases {json_boot()}", flush=True)
    if os.environ.get("LIVEPAD_LOCAL_TEST"):
        # Pod-side smoke run: python handler.py with LIVEPAD_LOCAL_TEST=1
        import json

        print(json.dumps({k: v for k, v in safe_handle({"input": {"mode": "warmup"}}).items()}))
    else:
        import runpod

        runpod.serverless.start({"handler": safe_handle})
