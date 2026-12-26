"""Push the LivePad worker code to the RunPod endpoint (v2 API, key from ~/.config/livepad/runpod.env).

The worker code (handler.py + imaging.py) rides in the endpoint env as LIVEPAD_APP_B64, so a code
change needs no Docker build and no pod: edit, run the tests, `python3 deploy.py push`. RunPod cuts a
new release; running workers keep the old code until they cycle (idle timeout), new workers get it.
Nothing secret is printed.

Usage:
  python3 gpu/deploy.py push      replace LIVEPAD_APP_B64 (other env kept), print the new version
  python3 gpu/deploy.py status    endpoint settings without env values
  python3 gpu/deploy.py template  (first deploy only) create the seed template via GraphQL
"""
import json
import time
import os
import sys
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "tools"))
from bundle import bundle  # noqa: E402

STATE = os.path.join(HERE, "deployed.json")
KEY_FILE = os.path.expanduser("~/.config/livepad/runpod.env")
GRAPHQL = "https://api.runpod.io/graphql"
V2 = "https://api.runpod.io/v2"

IMAGE = "pytorch/pytorch:2.14.1-cuda12.6-cudnn9-runtime"
START = (
    "bash -c 'set -e; mkdir -p /opt/lp/app; tar xf /runpod-volume/livepad/venv.tar -C /opt/lp; "
    "echo \"$LIVEPAD_APP_B64\" | base64 -d | tar xz -C /opt/lp/app; "
    "exec /opt/lp/venv/bin/python -u /opt/lp/app/handler.py'"
)


def api_key() -> str:
    with open(KEY_FILE) as f:
        for line in f:
            if line.startswith("RUNPOD_API_KEY="):
                return line.split("=", 1)[1].strip().strip('"')
    raise SystemExit(f"RUNPOD_API_KEY missing in {KEY_FILE}")


def gql(query: str, variables: dict) -> dict:
    req = urllib.request.Request(
        GRAPHQL,
        data=json.dumps({"query": query, "variables": variables}).encode(),
        headers={"content-type": "application/json", "authorization": f"Bearer {api_key()}", "user-agent": "livepad-deploy"},
    )
    with urllib.request.urlopen(req, timeout=30) as r:
        out = json.load(r)
    if out.get("errors"):
        raise SystemExit(f"graphql error: {json.dumps(out['errors'])[:500]}")
    return out["data"]


def v2(method: str, path: str, body=None) -> dict:
    req = urllib.request.Request(
        V2 + path,
        data=None if body is None else json.dumps(body).encode(),
        method=method,
        headers={"content-type": "application/json", "authorization": f"Bearer {api_key()}", "user-agent": "livepad-deploy"},
    )
    with urllib.request.urlopen(req, timeout=30) as r:
        return json.load(r)


def status() -> dict:
    ep = v2("GET", f"/serverless/{load_state()['endpointId']}")
    ep["env"] = sorted(ep.get("env", {}))  # names only
    return {k: ep.get(k) for k in ("id", "name", "version", "image", "gpu", "workers", "timeout", "flashboot", "dataCenterIds", "env")}


def bundle_from_git(rev: str) -> str:
    """The worker bundle as it was at a git revision (rollback: push --rev <commit>)."""
    import base64
    import io
    import subprocess
    import tarfile

    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w:gz", compresslevel=9) as tar:
        for name in ("handler.py", "imaging.py"):
            data = subprocess.run(["git", "-C", HERE, "show", f"{rev}:gpu/{name}"], check=True, capture_output=True).stdout
            info = tarfile.TarInfo(name)
            info.size = len(data)
            info.mode = 0o644
            tar.addfile(info, io.BytesIO(data))
    return base64.b64encode(buf.getvalue()).decode("ascii")


def push(rev: str = "") -> None:
    """Send the worker code (gpu/handler.py + imaging.py, or as at git `rev`) to the endpoint env.
    The previous bundle is printed to the log first so it can be restored by hand too."""
    ep_id = load_state()["endpointId"]
    env = v2("GET", f"/serverless/{ep_id}").get("env", {})
    if any(v == "[redacted]" for v in env.values()):
        raise SystemExit("endpoint env has redacted values; refusing to overwrite them")
    old = env.get("LIVEPAD_APP_B64", "")
    env["LIVEPAD_APP_B64"] = bundle_from_git(rev) if rev else bundle()
    if env["LIVEPAD_APP_B64"] == old:
        print(json.dumps({"id": ep_id, "unchanged": True}))
        return
    out = v2("PATCH", f"/serverless/{ep_id}", {"env": env})
    st = load_state()
    st["appBundleChars"] = len(env["LIVEPAD_APP_B64"])
    st["pushedAt"] = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
    st["pushedRev"] = rev or "worktree"
    save_state(st)
    print(json.dumps({"id": out.get("id"), "version": out.get("version"), "bundleChars": len(env["LIVEPAD_APP_B64"]), "previousBundleChars": len(old)}))


def load_state() -> dict:
    if os.path.exists(STATE):
        with open(STATE) as f:
            return json.load(f)
    return {}


def save_state(st: dict) -> None:
    with open(STATE, "w") as f:
        json.dump(st, f, indent=1)
        f.write("\n")


def template() -> None:
    st = load_state()
    env = {
        "LIVEPAD_APP_B64": bundle(),
        "LIVEPAD_MODEL_DIR": "/runpod-volume/livepad/models/FLUX.2-klein-4B",
        "LIVEPAD_COPY_LOCAL": "1",
        "HF_HUB_OFFLINE": "1",
        "PYTHONUNBUFFERED": "1",
    }
    inp = {
        "name": "livepad-klein-worker",
        "imageName": IMAGE,
        "dockerArgs": START,
        "containerDiskInGb": 30,
        "volumeInGb": 0,
        "volumeMountPath": "/workspace",
        "isServerless": True,
        "ports": "",
        "readme": "LivePad FLUX.2 klein 4B worker. Source: livepad repo gpu/.",
        "env": [{"key": k, "value": v} for k, v in env.items()],
    }
    if st.get("templateId"):
        inp["id"] = st["templateId"]
    data = gql("mutation($input: SaveTemplateInput) { saveTemplate(input: $input) { id name imageName } }", {"input": inp})
    t = data["saveTemplate"]
    st["templateId"] = t["id"]
    st["image"] = t["imageName"]
    st["appBundleChars"] = len(env["LIVEPAD_APP_B64"])
    save_state(st)
    print(json.dumps({"templateId": t["id"], "name": t["name"], "bundleChars": st["appBundleChars"]}))


if __name__ == "__main__":
    cmd = sys.argv[1] if len(sys.argv) > 1 else "show"
    if cmd == "template":
        template()
    elif cmd == "push":
        push(sys.argv[3] if len(sys.argv) > 3 and sys.argv[2] == "--rev" else "")
    elif cmd == "status":
        print(json.dumps(status(), indent=1))
    else:
        print(json.dumps(load_state(), indent=1))
