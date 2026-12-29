"""Structural checks and controlled timeline variants for the original lighthouse."""
import hashlib
import struct
import sys
from collections import Counter
from pathlib import Path
from zlib import decompress

import as3_fixture as a
import fixture as f
from fixture import tag, matrix, move, u16, u32

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / ".build/sky"
EXAMPLE = ROOT / "examples/月岬灯塔.swf"
CAPTURES = ROOT / "tests/baselines/lighthouse"
ORIGINAL_SHA256 = "fa75a98eb928b924c68766ee62d38d7872807dabb2ca5cce88711cdab0297bac"


def word(data, i=0):
    return struct.unpack_from("<H", data, i)[0]


def tags(data, pos):
    while pos < len(data):
        start = pos
        header = word(data, pos)
        pos += 2
        kind, size = divmod(header, 64)
        if size == 63:
            size, = struct.unpack_from("<I", data, pos)
            pos += 4
        end = pos + size
        assert end <= len(data)
        yield start, kind, data[pos:end]
        pos = end
        if kind == 0:
            assert size == 0 and pos == len(data)
            return
    raise ValueError("missing End")


class Bits:
    """Read the bit-packed fields used here without calling the fixture writer."""
    def __init__(self, p, pos):
        self.bits = "".join(f"{b:08b}" for b in p[pos:])
        self.base = pos
        self.i = 0

    def read(self, n):
        self.i += n
        assert self.i <= len(self.bits)
        return int(self.bits[self.i-n:self.i],2) if n else 0

    def signed(self, count):
        n = self.read(5)
        values = [self.read(n) for _ in range(count)]
        return [v-(1<<n) if n and v>>(n-1) else v for v in values]

    def end(self):
        assert self.read(-self.i % 8) == 0
        return self.base+self.i//8


def read_matrix(p, start):
    bits = Bits(p,start)
    scale = bits.signed(2) if bits.read(1) else [65536,65536]
    assert bits.read(1) == 0  # no initial skew in this scene
    translation = bits.signed(2)
    return bits.end(), scale, translation


def check_art(p, kind, ids):
    bits = Bits(p,2)
    xmin,xmax,ymin,ymax = bits.signed(4)
    assert xmax > xmin and ymax > ymin
    pos = bits.end()
    if kind == 37:  # DefineEditText, device font, color, layout, empty variable
        assert p[pos:pos+2] == b"\x8d\x20" and ids[word(p,pos+2)] == 48
        assert word(p,pos+4) > 0 and p[pos+10] <= 3
        assert p[pos+19] == p[-1] == 0 and p[pos+20:-1].decode("utf8")
        return
    assert p[pos] == 1  # one fill, either solid RGBA or a clipped bitmap
    if p[pos+1] == 0:
        pos += 6
    else:
        assert p[pos+1] == 0x41 and ids[word(p,pos+2)] == 36
        pos,scale,translate = read_matrix(p,pos+4)
        assert scale == [80*65536]*2 and translate == [0,0]
    assert p[pos:pos+2] == b"\x00\x10"  # no lines, one bit per fill index
    bits = Bits(p,pos+2)
    x = y = 0
    while True:
        if bits.read(1):
            assert bits.read(1) == 1  # straight edge
            n = bits.read(4)+2
            assert bits.read(1) == 1  # general line
            dx,dy = (bits.read(n) for _ in range(2))
            x += dx-(1<<n) if dx>>(n-1) else dx
            y += dy-(1<<n) if dy>>(n-1) else dy
        else:
            style = bits.read(5)
            if not style:
                break
            assert style == 5
            x,y = bits.signed(2)
            assert bits.read(1) == 1
        assert xmin <= x <= xmax and ymin <= y <= ymax
    assert bits.end() == len(p)


def check_change(abc):
    # Fixed method index, signature and pool references of the original ABC.
    # Both s24 displacements are relative to the next instruction.
    header = bytes.fromhex("07 0c 02 09 12 1c")
    assert abc.count(header) == 1
    start = abc.index(header)+len(header)
    code = abc[start:start+28]
    assert code[:8] == bytes.fromhex("d0 30 d0 66 2c 24 01 14")
    assert code[11:18] == bytes.fromhex("d0 2c 13 4f 2b 01 10")
    assert code[21:] == bytes.fromhex("d0 24 01 4f 2b 01 47")
    for after,target in [(11,21),(21,27)]:
        assert after+int.from_bytes(code[after-3:after],"little",signed=True) == target


def check(data, dawn_depth=1):
    assert data[:4] == b"FWS\x0a" and data[4:8] == u32(len(data))
    bits = Bits(data,8)
    assert bits.signed(4) == [0,17600,0,10800]
    end = bits.end()
    assert word(data,end) == 24*256 and word(data,end+2) == 2
    top = list(tags(data, end+4))
    assert top[0][1:] == (69, u32(8))
    ids, clips, counts = {}, {}, Counter()

    def timeline(records, frames, root):
        live, shown = {}, 0
        for pos, k, p in records:
            counts[k] += 1
            if k in (32,36,37,39,48):
                cid = word(p)
                assert root and cid and cid not in ids
                if k in (32,37):
                    check_art(p,k,ids)
                if k == 39:
                    clips[cid] = timeline(tags(p,4), word(p,2), False)
                if k == 36:
                    assert word(data,pos) & 63 == 63
                    assert p[2] == 5 and len(decompress(p[7:])) == 4*word(p,3)*word(p,5)
                if k == 48:
                    assert p[2:] == b"\x04\x01\x05_sans\0\0"
                ids[cid] = k
            elif k == 26:
                depth, cid = word(p,1), word(p,3)
                assert p[0] in (6,38) and cid in ids and 0 < depth < 16385 and depth not in live
                end,scale,offset = read_matrix(p,5)
                assert scale == [65536,65536]
                if p[0] == 38:
                    assert p[-1] == 0 and p[end:-1].decode("utf8") in (
                        "beam","power","palette","glow","season","count","caption")
                else:
                    assert end == len(p)
                live[depth] = cid
                if root and cid in (41,77):
                    assert offset == [0,0] and depth == (1 if cid == 41 else dawn_depth)
                    print(f"0x{pos:04x} place depth {depth}: #{cid}, {clips[cid]} children, {p.hex(' ')}")
            elif k == 28:
                assert len(p) == 2 and word(p) in live
                print(f"0x{pos:04x} remove depth {word(p)}")
                del live[word(p)]
            elif k == 1:
                assert not p
                shown += 1
                if root:
                    sky = live[1 if shown == 1 else dawn_depth]
                    assert sky == (41 if shown == 1 else 77) and len(live) == 16
                    print(f"0x{pos:04x} frame {shown}: {len(live)} live, sky #{sky}")
            elif k == 43:
                assert root and p == (b"night\0", b"dawn\0")[shown]
            elif k == 82:
                assert root and p[:15] == u32(1)+b"lighthouse\0" and p[15:19] == u16(16)+u16(46)
                check_change(p[15:])
                print(f"0x{pos:04x} ABC 46.16: {len(p)-15} bytes")
            elif k == 76:
                assert root and p == u16(1)+u16(0)+b"Lighthouse\0"
            else:
                assert k in (69,9,0)
        assert shown == frames
        return len(live)

    timeline(top, 2, True)
    assert counts[69] == counts[76] == counts[82] == 1
    print(len(data), "bytes; SHA256", hashlib.sha256(data).hexdigest())
    print("definitions", len(ids), "top tags", len(top), "all tags", dict(sorted(counts.items())))


def place(depth, cid, x=0, y=0, *, name="", ratio=None, replace=False, version=2):
    if version == 1:
        return tag(4, u16(cid)+u16(depth)+matrix(x,y))
    flags = 6 | int(replace) | (16 if ratio is not None else 0) | (32 if name else 0)
    body = bytes([flags]) + (b"\0" if version == 3 else b"") + u16(depth)+u16(cid)+matrix(x,y)
    if ratio is not None:
        body += u16(ratio)
    if name:
        body += name.encode()+b"\0"
    return tag(70 if version == 3 else 26, body)


def rewrite(data, changes):
    for before, after in changes:
        assert data.count(before) == 1
        data = data.replace(before, after)
    return data[:4]+u32(len(data))+data[8:]


def grid(data):
    # Preserve the actual sky and navigation. Exercise different placement
    # sequences in parallel, with a spare depth after each test.
    lib = f.Library()
    lib.defs = [b""] * 200
    f.device = 1
    colors = [lib.shape(c, f.box(0,0,42,42)) for c in ("42ded5","ff9759")]
    sprites = [lib.clip([move(1,c)]) for c in colors]
    first = move(40,lib.shape("0c1226", f.box(12,110,856,322)))
    second = b""
    trials = [
        ("Original", {}, {}), ("Ratio -/0", {}, dict(ratio=0)),
        ("Ratio -/1", {}, dict(ratio=1)), ("Ratio 0/1", dict(ratio=0), dict(ratio=1)),
        ("Ratio 1/1", dict(ratio=1), dict(ratio=1)), ("Ratio 1/2", dict(ratio=1), dict(ratio=2)),
        ("Ratio 1/-", dict(ratio=1), {}), ("Names A/B", dict(name="objA"), dict(name="objB")),
        ("Name A/A",dict(name="objC"),dict(name="objC")), ("Replace",{},dict(replace=True)),
        ("Replace + 1",{},dict(replace=True,ratio=1)), ("New depth",{},{}),
        ("Reverse IDs",{},{}), ("Shapes",{},{}), ("Place3",dict(version=3),dict(version=3)),
        ("Remove1",{},{}), ("Place1",dict(version=1),dict(version=1)), ("Shape/clip",{},{}),
        ("Clip/shape",{},{}), ("Overlay",{},{}),
    ]
    for i,(name, old, new) in enumerate(trials):
        x,y = 25+(i%4)*213,122+(i//4)*64
        d = 50+i*3
        label = lib.field(chr(65+i)+"  "+name,153,29,15)
        first += move(d+2,label,x+49,y+9)
        c1,c2 = {"Shapes":colors, "Shape/clip":(colors[0], sprites[1]),
                 "Clip/shape":(sprites[0],colors[1]), "Reverse IDs":sprites[::-1]}.get(name,sprites)
        first += place(d,c1,x,y,**old)
        if name == "Remove1":
            second += tag(5,u16(c1)+u16(d))
        elif not new.get("replace") and name != "Overlay":
            second += tag(28,u16(d))
        second += place(d+int(name in ("New depth","Overlay")),c2,x,y,**new)
    abc = tag(82,u32(1)+b"lighthouse\0"+a.program(probe=True))
    return rewrite(data, [(abc,b"".join(lib.defs)+abc),
                          (tag(1)+tag(43,b"dawn\0"),first+tag(1)+tag(43,b"dawn\0")),
                          (move(1,77)+tag(1)+tag(0),move(1,77)+second+tag(1)+tag(0))])


def measure():
    """Compare the archived captures. No player or regenerated files needed."""
    import numpy as np
    from PIL import Image

    def scenery(name):
        with Image.open(CAPTURES / name) as im:
            rgb = np.asarray(im.convert("RGB"), dtype=np.int16)
        if name.endswith(".jpg"):
            assert rgb.shape == (1035,1542,3)
            rgb = rgb[90:1035,1:1541]
        assert rgb.shape == (945,1540,3)
        return rgb[2:775,2:1538]

    for left,right in [("original-return.jpg","original-return.png"),
                       ("fixed-off-return.jpg","html-off-return.png"),
                       ("fixed-off.jpg","fixed-off-return.jpg")]:
        diff = np.abs(scenery(left)-scenery(right))
        print(f"{left} / {right}: mean {diff.mean():.4f}, "
              f"pixels > 40: {(diff.max(axis=2)>40).mean():.2%}, max {diff.max()}")


if __name__ == "__main__":
    if not __debug__:
        raise RuntimeError("Run without -O to enable conformance assertions")
    if sys.argv[1:] == ["--measure"]:
        measure()
        sys.exit(0)
    if sys.argv[1:]:
        sys.exit("usage: python tests/fixtures/lighthouse_audit.py [--measure]")
    original = a.movie(a.program(),separate_skies=False)
    assert hashlib.sha256(original).hexdigest() == ORIGINAL_SHA256
    check(original)
    fixed = EXAMPLE.read_bytes()
    assert fixed == a.movie(a.program())
    check(fixed,2)
    OUT.mkdir(parents=True, exist_ok=True)
    probe = a.movie(a.program(probe=True),separate_skies=False)
    (OUT/"grid.swf").write_bytes(grid(probe))
    (OUT/"ratio.swf").write_bytes(rewrite(original, [(move(1,77),place(1,77,ratio=1))]))
    control = rewrite(fixed, [(move(2,77),move(1,77))])
    assert len(fixed) == len(control) == len(original)
    assert [i for i,(x,y) in enumerate(zip(fixed,control)) if x != y] == [0x6fc0]
    assert sum(x != y for x,y in zip(fixed,original)) == 12
    assert fixed[:0x6e8f] == original[:0x6e8f]  # includes all assets and ABC
    (OUT/"control.swf").write_bytes(control)
