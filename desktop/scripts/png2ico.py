#!/usr/bin/env python3
"""Packs PNG files into one .ico (PNG-compressed entries, Vista and later).
Usage: png2ico.py out.ico 16.png 32.png ... (each square, 256 px at most)"""
import struct
import sys

out, *pngs = sys.argv[1:]
blobs = []
for p in pngs:
    d = open(p, "rb").read()
    w, h = struct.unpack(">II", d[16:24])
    blobs.append((w, h, d))
header = struct.pack("<HHH", 0, 1, len(blobs))
offset = 6 + 16 * len(blobs)
entries = b""
for w, h, d in blobs:
    entries += struct.pack("<BBBBHHII", w % 256, h % 256, 0, 0, 1, 32, len(d), offset)
    offset += len(d)
with open(out, "wb") as f:
    f.write(header + entries + b"".join(d for _, _, d in blobs))
