#!/usr/bin/env python3
"""Drive the LivePad app on an emulator for proof screenshots.

Usage: emu.py <serial> <command> [args]
  tap-text <text>             tap the first node whose text or content-desc equals <text>
  stylus-path <x,y> <x,y>...  draw one stylus stroke through the points (screen px)
  stylus-circle <cx> <cy> <r> draw a stylus circle
  shot <file.png>             screenshot to a file
  rotate <0|1>                0 = portrait, 1 = landscape
Never run against a real phone: it may be in use.
"""
import math
import re
import subprocess
import sys
import xml.etree.ElementTree as ET


def adb(serial, *args, capture=False):
    cmd = ["adb", "-s", serial, *args]
    if capture:
        return subprocess.run(cmd, check=True, capture_output=True).stdout
    subprocess.run(cmd, check=True)


def find(serial, text):
    adb(serial, "shell", "uiautomator", "dump", "/sdcard/ui.xml", capture=True)
    xml = adb(serial, "exec-out", "cat", "/sdcard/ui.xml", capture=True)
    root = ET.fromstring(xml)
    for n in root.iter("node"):
        if n.get("text") == text or n.get("content-desc") == text:
            x1, y1, x2, y2 = map(int, re.findall(r"\d+", n.get("bounds")))
            return (x1 + x2) // 2, (y1 + y2) // 2
    raise SystemExit(f"no node with text {text!r}")


def stylus_path(serial, pts):
    # One shell call so the stroke is not split by adb round trips.
    cmds = [f"input stylus motionevent DOWN {pts[0][0]} {pts[0][1]}"]
    cmds += [f"input stylus motionevent MOVE {x} {y}" for x, y in pts[1:]]
    cmds.append(f"input stylus motionevent UP {pts[-1][0]} {pts[-1][1]}")
    adb(serial, "shell", "; ".join(cmds))


def main():
    serial, cmd, *rest = sys.argv[1:]
    if serial.startswith("192.") or "SM_" in serial:
        raise SystemExit("refusing to drive a phone; emulator only")
    if cmd == "tap-text":
        x, y = find(serial, rest[0])
        adb(serial, "shell", "input", "tap", str(x), str(y))
    elif cmd == "long-press-text":
        x, y = find(serial, rest[0])
        adb(serial, "shell", "input", "swipe", str(x), str(y), str(x), str(y), "900")
    elif cmd == "stylus-path":
        stylus_path(serial, [tuple(map(int, p.split(","))) for p in rest])
    elif cmd == "stylus-circle":
        cx, cy, r = map(int, rest)
        pts = [(int(cx + r * math.cos(a / 24 * 2 * math.pi)), int(cy + r * math.sin(a / 24 * 2 * math.pi))) for a in range(25)]
        stylus_path(serial, pts)
    elif cmd == "shot":
        with open(rest[0], "wb") as f:
            f.write(adb(serial, "exec-out", "screencap", "-p", capture=True))
    elif cmd == "rotate":
        adb(serial, "shell", "settings", "put", "system", "accelerometer_rotation", "0")
        adb(serial, "shell", "settings", "put", "system", "user_rotation", rest[0])
    else:
        raise SystemExit(__doc__)


if __name__ == "__main__":
    main()
