"""Measure one cold start of the LivePad endpoint from the Mac (round 2, builder B).

  python3 coldstart.py --gap-min 170 [--note "..."]

Sends one `warmup` job with /run, polls /status every 0.25 s and /health every 1 s, and logs
when each state began (IN_QUEUE, IN_PROGRESS, COMPLETED) and when /health first showed an
initializing or a ready worker. The worker's own meta (boot phases, FlashBoot hints) comes
back in the job output. One line goes to docs/reports/shots/r2b-coldstart.jsonl.

Costs one cold start plus the 300 s idle tail (about A$0.20) unless the worker is already warm.
"""
import argparse
import json
import os
import sys
import threading
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import bench  # noqa: E402

OUT = os.path.join(bench.SHOTS, "r2b-coldstart.jsonl")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--gap-min", type=float, required=True, help="minutes since the worker last went cold (or since the last job ended)")
    ap.add_argument("--note", default="")
    a = ap.parse_args()

    health_log = []
    stop = threading.Event()
    t0 = time.time()

    def watch_health():
        seen = set()
        while not stop.is_set():
            try:
                h = bench.call("/health", timeout=10)
                w = h.get("workers", {})
                for k in ("initializing", "ready", "running", "idle"):
                    if w.get(k) and k not in seen:
                        seen.add(k)
                        health_log.append({"state": k, "at_s": round(time.time() - t0, 2)})
            except Exception as e:  # noqa: BLE001
                health_log.append({"error": str(e)[:80], "at_s": round(time.time() - t0, 2)})
            stop.wait(1.0)

    before = bench.call("/health", timeout=10)
    th = threading.Thread(target=watch_health, daemon=True)
    th.start()
    st = bench.call("/run", {"input": {"mode": "warmup"}})
    jid = st["id"]
    phases = {st.get("status"): round(time.time() - t0, 2)}
    while st.get("status") not in ("COMPLETED", "FAILED", "CANCELLED", "TIMED_OUT"):
        if time.time() - t0 > 600:
            raise SystemExit(f"timeout {jid} {st.get('status')}")
        time.sleep(0.25)
        st = bench.call(f"/status/{jid}")
        phases.setdefault(st.get("status"), round(time.time() - t0, 2))
    stop.set()
    out = st.get("output") or {}
    rec = {
        "at": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
        "gap_min": a.gap_min,
        "note": a.note,
        "wall_s": round(time.time() - t0, 2),
        "phases_s": phases,
        "health_before": before.get("workers"),
        "health_seen": health_log,
        "delay_ms": st.get("delayTime"),
        "exec_ms": st.get("executionTime"),
        "worker": {k: out.get(k) for k in ("version", "gpu", "first_job_on_worker", "boot_s", "copy_ms", "load_ms", "boot") if k in out},
        "job": jid,
    }
    with open(OUT, "a") as f:
        f.write(json.dumps(rec) + "\n")
    print(json.dumps(rec, indent=1))


if __name__ == "__main__":
    main()
