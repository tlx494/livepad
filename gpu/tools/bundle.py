"""Pack the worker code (handler.py + imaging.py) as base64 tar.gz for the LIVEPAD_APP_B64 env var.

The serverless worker's start command unpacks it into /opt/lp/app, so code changes need no
Docker build and no pod: update the env var and the endpoint rolls new workers.
Usage: python3 bundle.py            -> prints the base64 string
       python3 bundle.py --size     -> prints its length (RunPod env values must stay small)
"""
import base64
import io
import os
import sys
import tarfile

HERE = os.path.dirname(os.path.abspath(__file__))
GPU = os.path.dirname(HERE)
FILES = ["handler.py", "imaging.py"]


def bundle() -> str:
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w:gz", compresslevel=9) as tar:
        for name in FILES:
            info = tar.gettarinfo(os.path.join(GPU, name), arcname=name)
            info.mtime = 0
            info.uid = info.gid = 0
            info.uname = info.gname = ""
            with open(os.path.join(GPU, name), "rb") as f:
                tar.addfile(info, f)
    return base64.b64encode(buf.getvalue()).decode("ascii")


if __name__ == "__main__":
    b = bundle()
    print(len(b) if "--size" in sys.argv else b)
