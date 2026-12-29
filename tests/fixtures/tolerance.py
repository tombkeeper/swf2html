"""Small independent playback cases, built only from local vector primitives."""
from pathlib import Path
from fixture import Library, box, tag, move, matrix, rect, u16, u32


def movie(lib, frames):
    body = rect(0, 0, 4800, 1600) + u16(10*256) + u16(len(frames))
    body += tag(9, bytes.fromhex("eef1ff")) + b"".join(lib.defs)
    body += b"".join(f+tag(1) for f in frames) + tag(0)
    return b"FWS\x08"+u32(len(body)+8)+body


def jump(n):
    return b"\x81\x02\0"+u16(n)


def reference():
    # Three possible marker positions distinguish ignoring a bad jump from
    # clamping it to the last frame. The empty depth is intentionally unpopulated.
    lib = Library()
    tile = lib.shape(b"\x41"+u16(65535)+matrix(sx=20, sy=20), box(0, 0, 32, 32))
    mark = lib.shape("186840", box(0, 0, 40, 40))
    base = move(1, tile, 8, 24)+move(2, 61000)+move(3, mark, 60, 20)
    return movie(lib, [base+tag(12, jump(98)+b"\7\0"),
                       move(3, 0, 120, 20), move(3, 0, 180, 20)+tag(12, b"\7\0")])


def isolated():
    lib = Library()
    # Drawing, movement, frame actions and a stop are separate operations.
    marker = lib.shape("186840", box(0, 0, 40, 40))
    tile = lib.shape("1d5791", box(0, 0, 32, 32))
    return movie(lib, [move(1, tile, 8, 24)+move(3, marker, 60, 20),
                       move(3, 0, 120, 20), move(3, 0, 180, 20)+tag(12, b"\7\0")])


def damaged():
    lib = Library()
    invalid = lib.add(21, b"not an encoded bitmap")
    tile = lib.shape(b"\x41"+u16(invalid)+matrix(sx=20, sy=20), box(0, 0, 32, 32))
    mark = lib.shape("186840", box(0, 0, 40, 40))
    sound = lib.add(14, b"\x26"+u32(576)+b"\0\0broken")
    gradient = b"\x10"+matrix(sx=0, sy=0)+b"\2\0"+bytes.fromhex("ef9700ff")+b"\xff"*5
    flat = lib.shape(gradient, box(0, 0, 16, 16))
    # The nested sprite has a missing child. A second sprite references itself.
    child = lib.clip([move(1, 62000), tag(12, b"\x17\0")])
    cycle = lib.clip([move(1, len(lib.defs)+1)])
    base = move(1, tile, 8, 24)+move(2, child)+move(3, mark, 60, 20)+move(4, cycle)
    base += move(5, flat, 220, 10)
    base += tag(15, u16(sound)+b"\0")+tag(15, u16(65000)+b"\0")
    base += move(20, 0, 15, 20)+tag(12, b"\x08\0")  # unsupported ToggleQuality
    # Fail one isolated AVM1 stack, then execute another action block.
    return movie(lib, [base+tag(12, b"\x17\0"), move(3, 0, 120, 20)+tag(12, b"\x17\0"),
                       move(3, 0, 180, 20)+tag(12, b"\x17\0")+tag(12, b"\7\0")])


if __name__ == "__main__":
    folder = Path(".build/fixtures")
    folder.mkdir(parents=True, exist_ok=True)
    for case in (reference, isolated, damaged):
        (folder/("tolerance-"+case.__name__+".swf")).write_bytes(case())
