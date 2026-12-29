"""Generate a small original Flash 8 test movie. No external art or fonts needed."""
from math import cos, sin, tau, exp
from pathlib import Path
from struct import pack
from random import Random
from zlib import compress

def u16(x):
    return pack("<H", x)

def u32(x):
    return pack("<I", x)

def tag(kind, data=b""):
    n = len(data)
    return u16(kind * 64 + min(n, 63)) + (u32(n) if n >= 63 else b"") + data

def bits(n, v):
    return format(v & ((1 << n) - 1), f"0{n}b")

def size(*values):
    return max(abs(x).bit_length() for x in values) + 1

def numbers(*values):
    n = size(*values)
    return bits(5, n) + "".join(bits(n, x) for x in values)

def binary(s):
    return int(s + "0" * (-len(s) % 8), 2).to_bytes((len(s) + 7) // 8, "big")

def matrix(x=0, y=0, sx=1, sy=1, angle=0):
    a, d = round(sx * cos(angle) * 65536), round(sy * cos(angle) * 65536)
    b, c = round(sx * sin(angle) * 65536), round(-sy * sin(angle) * 65536)
    return binary("1"+numbers(a,d)+("1"+numbers(b,c) if b or c else "0")+numbers(round(x*20), round(y*20)))

def rect(x, y, w, h):
    return binary(numbers(x, x+w, y, y+h))

def move(z, symbol, x=0, y=0, angle=0, clip=0):
    flags = (6 if symbol else 5) | (64 if clip else 0)
    return tag(26, bytes([flags])+u16(z)+(u16(symbol) if symbol else b"")
               +matrix(x,y,angle=angle)+(u16(clip) if clip else b""))

def ring(x,y,r):
    return [(x+r*cos(i*tau/64),y+r*sin(i*tau/64)) for i in range(64)]

def box(x,y,w,h,r=0):
    if not r:
        return [(x,y),(x+w,y),(x+w,y+h),(x,y+h)]
    return [(cx+r*cos(i*tau/32),cy+r*sin(i*tau/32))
            for j,(cx,cy) in enumerate(((x+w-r,y+h-r),(x+r,y+h-r),(x+r,y+r),(x+w-r,y+r)))
            for i in range(j*8,j*8+9)]

def path(contours,scale):
    data=""
    for points in contours:
        coords=[(round(x*scale),round(y*scale)) for x,y in points]
        x,y=coords[0]
        data+="000101"+numbers(x,y)+"1"
        for tx,ty in coords[1:]+coords[:1]:
            dx,dy=tx-x,ty-y
            x,y=tx,ty
            if not (dx or dy):
                continue
            n=max(2,size(dx,dy))
            assert n<=17
            data+="11"+bits(4,n-2)+"1"+bits(n,dx)+bits(n,dy)
    return b"\x10"+binary(data+"000000")

def rgba(color):
    return bytes.fromhex(color+("ff" if len(color)==6 else ""))

class Library:
    def __init__(self):
        self.defs=[]
    def add(self,kind,body):
        index=len(self.defs)+1
        self.defs.append(tag(kind,u16(index)+body))
        return index
    def shape(self,paint,*contours):
        xs,ys=zip(*(v for pts in contours for v in pts))
        x,y=round(min(xs)*20),round(min(ys)*20)
        bounds=rect(x,y,round(max(xs)*20)-x,round(max(ys)*20)-y)
        fill=b"\0"+rgba(paint) if isinstance(paint,str) else paint
        return self.add(32,bounds+b"\1"+fill+b"\0"+path(contours,20))
    def clip(self,frames):
        return self.add(39,u16(len(frames))+b"".join(f+tag(1) for f in frames)+tag(0))
    def bitmap(self,w,h,pixel):
        raw=bytearray()
        for y in range(h):
            for x in range(w):
                r,g,b,a=pixel(x,y)
                raw.extend([a,round(r*a/255),round(g*a/255),round(b*a/255)])
        return self.add(36,b"\5"+u16(w)+u16(h)+compress(raw))
    def field(self,s,width,height,pt,color="e7eeff",var="",align=0):
        flags=0x2085 | (2 if var else 8)
        return self.add(37,rect(0,0,width*20,height*20)+u16(flags)+u16(device)+u16(pt*20)+rgba(color)
                        +(u16(12) if var else b"")+bytes([align])+bytes(8)+var.encode()+b"\0"+s.encode()+b"\0")
    def button(self,icon,action):
        up=self.shape("253650",box(-26,-17,52,34,10))
        hover=self.shape("405c7d",box(-26,-17,52,34,10))
        def record(s,shape,depth):
            return bytes([s])+u16(shape)+u16(depth)+matrix()+b"\0"
        parts=record(9,up,1)+record(6,hover,1)+record(7,icon,2)+b"\0"
        return self.add(34,b"\0"+u16(len(parts)+2)+parts+u16(0)+u16(8)+action+b"\0")

def wordmark(lib):
    alphabet={
        "O":[box(0,-900,800,900,260),box(190,-710,420,520,100)],
        "R":[[(0,0),(0,-900),(570,-900),(760,-760),(760,-420),(585,-315),(790,0),
              (550,0),(368,-290),(194,-290),(194,0)],box(194,-714,360,244,50)],
        "B":[[(0,0),(0,-900),(544,-900),(735,-780),(735,-540),(635,-454),(762,-353),
              (762,-128),(566,0)],box(191,-732,348,194,55),box(191,-368,364,200,55)],
        "I":[box(0,-900,194,900)],
        "T":[[(0,-900),(808,-900),(808,-710),(500,-710),(500,0),(304,0),(304,-710),(0,-710)]]
    }
    outlines=[path([p[0]]+[hole[::-1] for hole in p[1:]],1) for p in alphabet.values()]
    offset=2*(len(outlines)+1)
    offsets=b""
    for glyph in outlines:
        offsets+=u16(offset)
        offset+=len(glyph)
    name=b"Orbit Sans"
    face=lib.add(48,b"\4\1"+bytes([len(name)])+name+u16(len(outlines))+offsets+u16(offset)
                 +b"".join(outlines)+b"".join(u16(ord(s)) for s in alphabet))
    run=b"\x8f"+u16(face)+rgba("edf5ff")+pack("<hhH",0,570,620)+b"\5"
    positions=binary("".join(bits(3,i)+bits(11,dx) for i,dx in enumerate([606,584,584,264,570])))
    return lib.add(33,rect(0,0,2640,600)+matrix()+bytes([3,11])+run+positions+b"\0")

def background(x,y):
    a=exp(-((x-44)**2+(y-43)**2)/1450)
    b=exp(-((x-112)**2+(y-45)**2)/1500)
    return round(9+3*a+27*b),round(16+27*a+7*b),round(32+34*a+30*b),255

def movie():
    global device
    lib=Library()
    device=lib.add(48,b"\x04\x01\x05_sans\0\0")
    bg=lib.bitmap(160,100,background)
    backdrop=lib.shape(b"\x41"+u16(bg)+matrix(sx=100,sy=100),box(0,0,800,500))
    root=move(1,backdrop)
    rng=Random(1729)
    star=lib.shape("d6edff6c",ring(0,0,0.85))
    for z in range(2,106):
        root+=move(z,star,rng.randrange(10,790),rng.randrange(78,392))
    root+=move(110,wordmark(lib),40,24)
    root+=move(111,lib.field("双轨实验室",170,30,16,"b6c9e0"),187,29)
    root+=move(112,lib.field("点击名称可编辑",170,28,14,"b6c9e0",align=1),592,30)
    root+=move(113,lib.shape("adbedd40",box(40,78,720,1),box(400,110,1,340)))
    root+=move(114,lib.field("两组卫星可独立暂停、继续或复位",490,25,14,"adbed4",align=2),155,458)
    # Both panels instantiate the same two-level motion symbol. An independent
    # moon keeps orbiting even if the parent path is stopped.
    satellite=lib.shape("effaff",ring(0,0,10))
    halo=lib.shape("9bdfff44",ring(0,0,16))
    moon=lib.shape("ffcf77",ring(0,0,4))
    tiny=lib.clip([(move(1,halo)+move(2,satellite) if i==0 else b"")
                   +move(3,moon if i==0 else 0,25*cos(i*tau/48),25*sin(i*tau/48)) for i in range(48)])
    orbit=lib.shape("bedfff6c",ring(0,0,95),ring(0,0,94))
    outer=lib.shape("bedfff35",ring(0,0,120),ring(0,0,119))
    pause=lib.button(lib.shape("e6f8ff",box(-6,-7,4,14),box(2,-7,4,14)),b"\7")
    play=lib.button(lib.shape("7fe7d5",[(-5,-8),(8,0),(-5,8)]),b"\6")
    reset=lib.button(lib.shape("e6f8ff",box(-8,-7,3,14),[(7,-7),(-4,0),(7,7)]),
                     b"\x8c"+u16(5)+b"home\0\6")
    controls=move(6,pause,-62,162)+move(7,play,0,162)+move(8,reset,62,162)
    frames=[]
    for i in range(168):
        angle=i*tau/168-0.72
        data=(tag(43,b"home\0")+controls if not i else b"")
        data+=move(4,tiny if not i else 0,94.5*cos(angle),94.5*sin(angle))
        frames.append(data)
    system=lib.clip(frames)
    stripes=lib.bitmap(1,8,lambda x,y:(255,255,255,70 if y<3 else 0))
    texture=lib.shape(b"\x42"+u16(stripes)+matrix(sx=20,sy=20),box(-44,-44,88,88))
    disc=lib.shape("ffffff",ring(0,0,39))
    for n,(x,hue,caption) in enumerate(((220,"52dcca","星轨  A"),(580,"fe977b","星轨  B"))):
        z=120+20*n
        root+=move(z,orbit,x,237)+move(z+1,outer,x,237)
        ball=lib.bitmap(88,88,lambda a,b:tuple(round(v*(0.54+0.45*exp(-((a-31)**2+(b-17)**2)/2400)))
                         for v in rgba(hue)[:3])+(255,))
        globe=lib.shape(b"\x41"+u16(ball)+matrix(-44,-44,20,20),ring(0,0,39))
        root+=move(z+2,globe,x,237)+move(z+3,disc,x,237,clip=z+4)+move(z+4,texture,x,237,-0.38)
        root+=move(z+5,lib.field(caption,154,30,18,hue,"orbit"+str(n),2),x-77,88)
        root+=move(z+6,system,x,237)
    body=rect(0,0,16000,10000)+u16(24*256)+u16(1)+tag(69,bytes(4))+tag(9,bytes.fromhex("091020"))
    body+=b"".join(lib.defs)+root+tag(12,b"\7\0")+tag(1)+tag(0)
    return b"FWS\x08"+u32(len(body)+8)+body

def missing_bitmap_case():
    """Enter a frame with two missing bitmap fills, then move a valid one."""
    lib=Library()
    image=lib.bitmap(1,1,lambda x,y:(20,160,80,255))
    def tile(ref,kind):
        return lib.shape(bytes([kind])+u16(ref)+matrix(sx=20,sy=20),box(0,0,20,20))
    valid=tile(image,0x40)
    missing=tile(0xffff,0x41)
    other=tile(60001,0x40)
    frames=[move(3,valid,60),move(1,missing)+move(2,other,20),move(3,0,40)+tag(12,b"\7\0")]
    body=rect(0,0,1600,400)+u16(10*256)+u16(len(frames))+tag(9,bytes([255]*3))
    body+=b"".join(lib.defs)+b"".join(f+tag(1) for f in frames)+tag(0)
    return b"FWS\x08"+u32(len(body)+8)+body

def lifetime_case():
    """CWS with a stopped clip, two start times, transform edits and a re-placement."""
    global device
    lib=Library()
    device=lib.add(48,b"\x04\x01\x05_sans\0\0")
    square=lib.shape("dc4060",box(0,0,12,12))
    # Each instance defines bump(n) and counts its own updates. The second
    # update stops playback, so the fourth position must never be painted.
    def push(*values):
        payload=b"".join(b"\0"+v.encode()+b"\0" if isinstance(v,str) else b"\7"+u32(v) for v in values)
        return b"\x96"+u16(len(payload))+payload
    function_body=push("n")+b"\x1c\x50\x3e\0"  # get, increment, return
    header=b"bump\0"+u16(1)+b"n\0"+u16(len(function_body))
    init=b"\x9b"+u16(len(header))+header+function_body+push("count",0)+b"\x1d\0"
    update=push("count","count")+b"\x1c"+push(1,"bump")+b"\x3d\x1d"
    update+=push("count")+b"\x1c"+push(2)+b"\x48\x9d"+u16(2)+u16(1)+b"\7\0"
    clip=lib.clip([move(1,square)+tag(12,init),move(1,0,20)+tag(12,update),
                   move(1,0,40)+tag(12,update),move(1,0,60)])
    field=lib.field("original",180,30,16,"101010","status")
    def assign(value):
        data=b"\0status\0\0"+value.encode()+b"\0"
        return tag(12,b"\x96"+u16(len(data))+data+b"\x1d\0")
    frames=[
        move(1,clip,10,10)+move(3,field,10,70)+assign("First"),
        move(1,0,20,10)+move(2,clip,130,10)+assign("第二帧"),
        tag(28,u16(1)),
        move(1,clip,100,10,tau/4)+tag(12,b"\x07\0"),
    ]
    data=rect(0,0,4800,2400)+u16(12*256)+u16(len(frames))+tag(9,bytes([255]*3))
    data+=b"".join(lib.defs)+b"".join(f+tag(1) for f in frames)+tag(0)
    return b"CWS\x08"+u32(len(data)+8)+compress(data)

if __name__=="__main__":
    dest=Path("examples/双轨实验室.swf")
    dest.parent.mkdir(exist_ok=True)
    dest.write_bytes(movie())
    aux=Path(".build/fixtures/lifetime.swf")
    aux.parent.mkdir(parents=True,exist_ok=True)
    aux.write_bytes(lifetime_case())
    aux.with_name("missing-bitmap.swf").write_bytes(missing_bitmap_case())
