#!/usr/bin/env python3
"""Make android/app/src/main/assets/licences/licences.json, the list behind "Open source licences" in Settings.

    cd android && ./gradlew :app:releaseParts     # the libraries of the release app, from Gradle
    python3 android/tools/licences.py             # reads that list, writes the asset
    python3 android/tools/licences.py --self-test

Run both after any change of a library. LicencesTest fails until it is done.

A library's licence comes from its POM and its text from the library file, both in Gradle's own cache. Gradle
throws away old POMs; one that is gone is fetched from the same place Gradle had it from. Google's libraries under Google's terms carry a file with the open source parts inside
them (third_party_licenses.txt); those are listed too. What no file tells (fonts, icons, C++ code inside a .so)
is in OURS and INSIDE below, with its text in android/licences/. The shape is the web's (web/licences.mjs):
{"parts": [{name, version, licence, where, text, url?}], "texts": [...]}, each text once.
"""
import json
import re
import sys
import urllib.error
import urllib.request
import zipfile
from pathlib import Path
from xml.etree import ElementTree

ANDROID = Path(__file__).resolve().parent.parent
CACHE = Path.home() / ".gradle/caches/modules-2/files-2.1"
PARTS = ANDROID / "app/build/licences/release-parts.properties"
OUT = ANDROID / "app/src/main/assets/licences/licences.json"
MAVEN = ("https://dl.google.com/dl/android/maven2", "https://repo.maven.apache.org/maven2")  # settings.gradle.kts
TEXTS = ANDROID / "licences"

# Licence address in the POM -> its short name, and the text for a library that brings none of its own.
OPEN = {
    "apache.org/licenses/license-2.0": ("Apache-2.0", "apache-2.0.txt"),
    "opensource.org/licenses/mit": ("MIT", None),
}
# Not open source: Google's own terms, named as in the POM, with the address and no text.
TERMS = ("developers.google.com/ml-kit/terms", "developer.android.com/studio/terms")

# In the app itself, not from a library.
OURS = [
    ("Figtree", "OFL-1.1", "figtree.txt"),
    ("Material Symbols", "Apache-2.0", "apache-2.0.txt"),
]
# Code of others inside an open source library that its POM does not name: {library: [(name, licence, text)]}.
INSIDE = {
    # libink.so (its own strings name Abseil and protobuf; google/ink's MODULE.bazel names the rest)
    "androidx.ink:ink-nativeloader-android": [
        ("Abseil", "Apache-2.0", "apache-2.0.txt"),
        ("Ink Stroke Modeler", "Apache-2.0", "apache-2.0.txt"),
        ("libtess2", "SGI-B-2.0", "libtess2.txt"),
        ("Protocol Buffers", "BSD-3-Clause", "protobuf.txt"),
    ],
    # libimage_processing_util_jni.so
    "androidx.camera:camera-core": [("libyuv", "BSD-3-Clause", "libyuv.txt")],
    # assets/PublicSuffixDatabase.list
    "com.squareup.okhttp3:okhttp-android": [("Public Suffix List", "MPL-2.0", "mpl-2.0.txt")],
}


def coordinates(properties):
    """The "parts" line of the file Gradle wrote; a properties file escapes the colons."""
    line = next(x for x in properties.splitlines() if x.startswith("parts="))
    return line[len("parts="):].replace("\\", "").split()


def read_pom(pom):
    root = ElementTree.fromstring(pom)
    for e in root.iter():
        e.tag = e.tag.rsplit("}", 1)[-1]
    return root


def pom_parent(pom):
    """(group, name, version) of the parent, or None."""
    p = read_pom(pom).find("parent")
    return None if p is None else tuple(p.findtext(x).strip() for x in ("groupId", "artifactId", "version"))


def pom_licences(pom):
    """[(name, url)] of a POM's text; empty when it names none (a parent may)."""
    root = read_pom(pom)
    return [((x.findtext("name") or "").strip(), (x.findtext("url") or "").strip()) for x in root.findall("licenses/license")]


def third_party(index, blob):
    """[(name, text)] from Google's pair of files: a JSON of places, in bytes, and the text they point into."""
    return [(name, blob[p["start"]:p["start"] + p["length"]].decode("utf-8", "replace")) for name, p in json.loads(index).items()]


def tidy(text):
    lines = [x.rstrip() for x in text.replace("\r\n", "\n").replace("\f", "\n").split("\n")]
    return re.sub(r"\n{3,}", "\n\n", "\n".join(lines)).strip("\n")


def without_older(named):
    """Google's libraries carry the same part in several ages. A text goes when every line of it stands in another
    text of the same part, so no notice is lost."""
    out = []
    for name, text in sorted(set(named), key=lambda x: (x[0].lower(), -len(x[1]), x[1])):
        lines = {"".join(x.split()) for x in text.splitlines()}
        if not any(n == name and lines <= kept for n, _, kept in out):
            out.append((name, text, lines))
    return [(name, text) for name, text, _ in out]


class Table:
    """Parts and texts, each text once: two that differ only in spaces are one."""

    def __init__(self):
        self.parts, self.texts, self.at = [], [], {}

    def text(self, text):
        text = tidy(text)
        key = "".join(text.split())
        if not key:
            return -1
        if key not in self.at:
            self.at[key] = len(self.texts)
            self.texts.append(text)
        return self.at[key]

    def add(self, name, version, licence, where, text, url=None):
        part = {"name": name, "version": version, "licence": licence, "where": where, "text": text}
        if url:
            part["url"] = url
        if part not in self.parts:
            self.parts.append(part)


def files_of(coordinate):
    group, name, version = coordinate.split(":")
    folder = CACHE / group / name / version
    found = sorted(folder.glob("*/*"))
    code = [f for f in found if f.suffix in (".aar", ".jar") and not re.search(r"-(sources|javadoc|samples-sources)\.jar$", f.name)]
    if not code:
        sys.exit(f"{coordinate}: its file is not in Gradle's cache ({folder})")
    return pom_of(group, name, version), code


def pom_of(group, name, version):
    for f in (CACHE / group / name / version).glob("*/*.pom"):
        return f.read_bytes()
    for base in MAVEN:
        try:
            with urllib.request.urlopen(f"{base}/{group.replace('.', '/')}/{name}/{version}/{name}-{version}.pom", timeout=20) as r:
                return r.read()
        except urllib.error.HTTPError as e:
            if e.code != 404:
                raise
    sys.exit(f"{group}:{name}:{version}: no POM in Gradle's cache or its repositories")


def build(coordinates_):
    table = Table()
    own = lambda name: table.text((TEXTS / name).read_text("utf-8"))
    for name, licence, text in OURS:
        table.add(name, "", licence, "app", own(text))
    google_inside = []
    for c in coordinates_:
        pom, code = files_of(c)
        library, version = c.rsplit(":", 1)
        named = pom_licences(pom)
        while not named and (parent := pom_parent(pom)):
            pom = pom_of(*parent)
            named = pom_licences(pom)
        if not named:
            sys.exit(f"{c}: its POM names no licence")
        carried = []
        for f in code:
            with zipfile.ZipFile(f) as z:
                names = z.namelist()
                carried += [z.read(n).decode("utf-8", "replace") for n in names if re.search(r"(^|/)(licen[cs]e|notice|copying)[^/]*$", n, re.I)]
                if "third_party_licenses.json" in names:
                    google_inside += third_party(z.read("third_party_licenses.json"), z.read("third_party_licenses.txt"))
        terms = [(licence, url) for licence, url in named if any(t in url for t in TERMS)]
        for licence, url in terms:
            table.add(library, version, licence, "google", -1, url)
        if not terms:
            known = [next((v for k, v in OPEN.items() if k in url.lower()), (licence, None)) for licence, url in named]
            fallback = next((text for _, text in known if text), None)
            if not carried and not fallback:
                sys.exit(f"{c}: no text for its licence, {named}")
            # two licences in one POM are of one library: the second is of a part named in INSIDE
            text = table.text("\n\n".join(carried)) if carried else own(fallback)
            table.add(library, version, " and ".join(short for short, _ in known), "app", text)
        for name, licence, text in INSIDE.get(library, []):
            table.add(name, "", licence, "app", own(text))
    missing = [k for k in INSIDE if not any(c.startswith(k + ":") for c in coordinates_)]
    if missing:
        sys.exit(f"INSIDE names libraries the app no longer has: {', '.join(missing)}")
    for name, text in without_older(google_inside):
        # Google lists its own SDK among them, which is not open source
        table.add(name, "", "", "google" if "Android Software Development Kit License Agreement" in text else "inside", table.text(text))
    table.parts.sort(key=lambda p: ("app", "google", "inside").index(p["where"]))
    return {"parts": table.parts, "texts": table.texts}


def self_test():
    assert coordinates("#x\nparts=a\\:b\\:1 c\\:d\\:2\n") == ["a:b:1", "c:d:2"]
    pom = '<project xmlns="http://maven.apache.org/POM/4.0.0"><licenses><license><name> A </name><url>u</url></license></licenses></project>'
    assert pom_licences(pom) == [("A", "u")]
    assert pom_licences("<project/>") == []
    assert pom_parent("<project/>") is None
    assert pom_parent("<project><parent><groupId>g</groupId><artifactId>a</artifactId><version>1</version></parent></project>") == ("g", "a", "1")
    # places are bytes, not characters
    assert third_party('{"b":{"start":3,"length":2}}', "é\nhi".encode()) == [("b", "hi")]
    assert without_older([("a", "x\ny"), ("a", "x\ny\nz"), ("a", "w"), ("b", "x")]) == [("a", "x\ny\nz"), ("a", "w"), ("b", "x")]
    t = Table()
    assert [t.text("A  b\r\nc"), t.text("A b c"), t.text("d"), t.text(" \n")] == [0, 0, 1, -1]
    t.add("n", "1", "L", "app", 0)
    t.add("n", "1", "L", "app", 0)
    assert len(t.parts) == 1
    print("ok")


if __name__ == "__main__":
    if "--self-test" in sys.argv:
        self_test()
    else:
        made = build(coordinates(PARTS.read_text("utf-8")))
        OUT.parent.mkdir(parents=True, exist_ok=True)
        OUT.write_text(json.dumps(made, ensure_ascii=False, indent=0) + "\n", "utf-8")
        count = {w: sum(p["where"] == w for p in made["parts"]) for w in ("app", "google", "inside")}
        print(f"{OUT.name}: {count}, {len(made['texts'])} texts, {OUT.stat().st_size} bytes")
