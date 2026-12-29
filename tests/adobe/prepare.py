"""Rebuild all shipped movies in isolation. Only the signed player reads the two SWFs."""
import hashlib
import base64
import gzip
import json
import shutil
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
WORK = ROOT / ".build/adobe"
SAMPLES = ROOT / "examples/real"
CASES = json.loads((ROOT / "tests/fixtures/cases.json").read_text(encoding="utf-8"))


def digest(b):
    return hashlib.sha256(b).hexdigest()


def source(case):
    data = (SAMPLES/case["file"]).read_bytes()
    if digest(data) != case["sha256"]:
        raise ValueError(f"Unknown input: {case['file']}")
    if case["file"].endswith(".EXE"):
        size = int.from_bytes(data[-4:], "little")
        pe = int.from_bytes(data[60:64], "little")
        offset = len(data)-8-size
        if (data[:2] != b"MZ" or not 64 <= pe < offset-24 or data[pe:pe+4] != b"PE\0\0"
                or data[-8:-4] != b"\x56\x34\x12\xfa" or size < 8):
            raise ValueError("Invalid Projector")
        data = data[offset:-8]
    if data[:3] != b"FWS" or int.from_bytes(data[4:8],"little") != len(data):
        raise ValueError("Expected a complete uncompressed SWF for these cases")
    return data


def scene_json(page):
    head, data = page.split(b' id="movie">', 1)
    data = data.split(b"</script>", 1)[0]
    if head.endswith(b'<script type="application/gzip"'):
        return gzip.decompress(base64.b64decode(data, validate=True))
    if not head.endswith(b'<script type="application/json"'):
        raise ValueError("Unknown scene format")
    return data


def prepare():
    for sub in ["input","compiled","offline","live","browser"]:
        (WORK/sub).mkdir(parents=True,exist_ok=True)
    (WORK/"capture-status.json").write_text('{"completed":false}',encoding="utf8")
    paths = []
    for case in CASES:
        raw = source(case)
        (WORK/"input"/(case["id"]+".swf")).write_bytes(raw)
        paths.append(SAMPLES/case["file"])
    paths.extend(ROOT/"examples"/(name+".swf") for name in ["双轨实验室","月岬灯塔"])
    manifest = {}
    for i,path in enumerate(paths):
        tmp = WORK/"compiled"/path.name
        shutil.copyfile(path,tmp)
        subprocess.run([ROOT/"bin/swf2html.exe","--lang","zh",tmp],check=True,cwd=ROOT)
        out = tmp.with_suffix(".html").read_bytes()
        old = path.with_suffix(".html").read_bytes()
        scene = scene_json(out)
        for data in [path.read_bytes(),source(CASES[i]) if i<len(CASES) else b""]:
            if data and any(data in content or base64.b64encode(data) in content for content in (out,scene)):
                raise ValueError(f"Embedded input in {tmp}")
        manifest[path.name] = {"old":digest(old),"new":digest(out),"equal":old==out}
        (WORK/"offline"/tmp.with_suffix(".html").name).write_bytes(out)
    (WORK/"build.json").write_text(json.dumps(manifest,indent=2,ensure_ascii=False),encoding="utf-8")
    print("Byte-identical exports:",sum(x["equal"] for x in manifest.values()),"/",len(paths))


if __name__ == "__main__":
    prepare()
