"""Original AS3 integration movie. Build an ABC document class and a real
two-frame SWF alongside the other offline acceptance fixtures."""
from pathlib import Path
from math import cos, sin, tau
from random import Random
from struct import pack
import fixture as f
from fixture import Library, move, box, ring, rect, tag, u16, u32, matrix

def u(n):
    return bytes([n]) if n < 128 else bytes([128 | (n & 127)]) + u(n >> 7)

def seq(items):
    return u(len(items)) + b"".join(items)

def branch(op, n):
    return bytes([op]) + pack("<i", n)[:3]

class ABC:
    def __init__(self):
        self.strings=[]
        self.ns=[]
        self.names=[]
        self.methods=[]
        self.bodies=[]
        self.traits=[]

    def intern(self, pool, value):
        if value not in pool:
            pool.append(value)
        return u(pool.index(value)+1)

    def string(self,s):
        data=s.encode()
        return self.intern(self.strings,u(len(data))+data)

    def q(self,name):
        package,_,local=name.rpartition(".")
        ns=self.intern(self.ns,b"\x16"+self.string(package))
        return self.intern(self.names,b"\x07"+ns+self.string(local))

    def slot(self,name,kind):
        self.traits.append(self.q(name)+b"\0\0"+self.q(kind)+b"\0")

    def method(self,name,body,args=(),scope=9,trait=True):
        index=u(len(self.methods))
        self.methods.append(u(len(args))+self.q("void")+b"".join(self.q(t) for t in args)+self.string(name)+b"\0")
        self.bodies.append(index+u(12)+u(len(args)+1)+u(scope)+u(scope+9)+u(len(body))+body+b"\0\0")
        if trait:
            self.traits.append(self.q(name)+b"\x01\0"+index)
        return index

    def encode(self,instance,static,script):
        pool=b"\1\1\1"
        for items in (self.strings,self.ns,[],self.names):
            pool+=u(len(items)+1)+b"".join(items)
        return (u16(16)+u16(46)+pool+seq(self.methods)+b"\0\1"+instance+static+seq([script])+seq(self.bodies))

def program(case="lighthouse", *, probe=False):
    abc=ABC()
    q=abc.q
    this=b"\xd0"
    arg=b"\xd1"
    start=this+b"\x30"
    end=b"\x47"
    def get(n):return b"\x66"+q(n)
    def field(n):return this+get(n)
    def put(n):return b"\x61"+q(n)
    def lex(n):return b"\x60"+q(n)
    def text(s):return b"\x2c"+abc.string(s)
    def num(n):return b"\x24"+bytes([n&255])
    def call(n,k=0):return b"\x4f"+q(n)+u(k)
    def register(o,enum,method,remove=False):
        cls,prop=enum.split(".")
        return o+lex("flash.events."+cls)+get(prop)+field(method)+call("removeEventListener" if remove else "addEventListener",2)
    def settext(name,s):
        return (field("power")+get("caption") if name=="caption" else field(name))+text(s)+put("text")

    if case!="lighthouse":
        # A single-frame document with no timeline artwork, generated using
        # the older DoABC tag. All pixels and input handling come from ABC.
        main=q("Drawing")
        base=q("flash.display.Sprite")
        abc.slot("dot","flash.display.Sprite")
        display=field("dot")+get("graphics")
        init_code=(this+b"\x49\0"+this+b"\x5d"+base+b"\x4a"+base+u(0)+put("dot")
                   +display+num(114)+call("beginFill",1)
                   +display+num(10)+num(20)+num(8)+call("drawCircle",3)
                   +display+call("endFill")
                   +this+field("dot")+call("addChild",1)
                   +register(field("dot"),"MouseEvent.CLICK","shift"))
        if case=="limits":
            # An endless backwards branch must be interrupted by the VM.
            init_code+=b"\x09"+branch(0x10,-5)
        init=abc.method("Drawing",start+init_code+end,scope=8,trait=False)
        static=abc.method("staticInit",start+end,scope=7,trait=False)
        abc.method("shift",start+arg+get("currentTarget")+num(42)+put("x")
                   +register(field("dot"),"MouseEvent.CLICK","shift",True)+end,
                   ["flash.events.MouseEvent"],scope=8)
        return assemble(abc,main,base,init,static,False)

    main=q("Lighthouse")
    base=q("flash.display.MovieClip")
    for name in ["beam","power","palette","glow"]:
        abc.slot(name,"flash.display.MovieClip")
    for name in ["season","count"]:
        abc.slot(name,"flash.text.TextField")
    for name in ["ticks","pressed"]:
        abc.slot(name,"int")
    abc.slot("ready","Boolean")
    # A document constructor registers 0-based frame scripts. MovieClip
    # navigation and currentFrame use 1-based numbers.
    init=abc.method("Lighthouse",start+this+b"\x49\0"+this+num(0)+field("night")+num(1)+field("dawn")
                    +call("addFrameScript",4)+end,trait=False)
    static=abc.method("staticInit",start+end,scope=8,trait=False)
    attach=(this+b"\x26"+put("ready")
            +register(field("power"),"MouseEvent.CLICK","toggle")
            +register(field("palette"),"MouseEvent.CLICK","change")
            +register(field("stage"),"KeyboardEvent.KEY_DOWN","key")
            +register(this,"Event.ENTER_FRAME","sweep")
            +field("power")+b"\x26"+put("buttonMode")
            +field("palette")+b"\x26"+put("buttonMode")
            +settext("caption","关闭灯光")+settext("count","开关次数   0"))
    report=b""
    if probe:
        # Diagnostic only. Show frame / sky child count / same instance as
        # the previous frame, using the live Flash display list.
        abc.slot("previousSky","Object")
        sky=this+num(0)+b"\x46"+q("getChildAt")+u(1)
        report=(field("count")+text("F")+field("currentFrame")+b"\xa0"
                +text("/")+b"\xa0"+sky+get("numChildren")+b"\xa0"
                +text("/")+b"\xa0"+sky+field("previousSky")+b"\xac\xa0"+put("text")
                +this+sky+put("previousSky"))
    abc.method("night",start+this+call("stop")+settext("season","月夜")+field("ready")+branch(0x11,len(attach))+attach+report+end)
    abc.method("dawn",start+this+call("stop")+settext("season","晨曦")+report+end)
    # rotation = sin(ticks * 0.025) * 12 - 10
    abc.method("sweep",start+this+field("ticks")+b"\xc0"+put("ticks")
               +field("beam")+lex("Math")+field("ticks")+num(40)+b"\xa3\x46"+q("sin")+u(1)
               +num(12)+b"\xa2"+num(10)+b"\xa1"+put("rotation")+end,["flash.events.Event"])
    off=settext("caption","打开灯光")+register(this,"Event.ENTER_FRAME","sweep",True)
    on=settext("caption","关闭灯光")+register(this,"Event.ENTER_FRAME","sweep")
    toggle=(this+field("pressed")+b"\xc0"+put("pressed")
            +field("count")+text("开关次数   ")+field("pressed")+b"\xa0"+put("text")
            +field("beam")+field("beam")+get("visible")+b"\x96"+put("visible")
            +field("glow")+field("beam")+get("visible")+put("visible")
            +field("beam")+get("visible")+branch(0x11,len(off)+4)+off+branch(0x10,len(on))+on)
    abc.method("toggle",start+toggle+end,["flash.events.Event"])
    toggle_key=this+arg+call("toggle",1)
    abc.method("key",start+arg+get("keyCode")+lex("flash.ui.Keyboard")+get("SPACE")
               +branch(0x14,len(toggle_key))+toggle_key+end,["flash.events.KeyboardEvent"])
    dusk=this+text("dawn")+call("gotoAndStop",1)
    night=this+num(1)+call("gotoAndStop",1)
    abc.method("change",start+field("currentFrame")+num(1)+branch(0x14,len(dusk)+4)
               +dusk+branch(0x10,len(night))+night+end,["flash.events.MouseEvent"])
    return assemble(abc,main,base,init,static,True)

def assemble(abc,main,base,init,static,is_clip):
    start=b"\xd0\x30"
    end=b"\x47"
    def lex(n):return b"\x60"+abc.q(n)
    supers=["Object","flash.events.EventDispatcher"]+["flash.display."+n for n in
            ("DisplayObject","InteractiveObject","DisplayObjectContainer","Sprite","MovieClip")]
    if not is_clip:supers.pop()
    bootstrap=(start+b"\x65\0"+b"".join(lex(n)+b"\x30" for n in supers)
               +lex(supers[-1])+b"\x58\0"+b"\x1d"*len(supers)+b"\x68"+main+end)
    script=abc.method("scriptInit",bootstrap,scope=0,trait=False)
    instance=main+base+b"\0\0"+init+seq(abc.traits)
    return abc.encode(instance,static+b"\0",script+seq([main+b"\x04\1\0"]))

def named(z,shape,x,y,name):
    return tag(26,b"\x26"+u16(z)+u16(shape)+matrix(x,y)+name.encode()+b"\0")

def movie(abc, *, separate_skies=True):
    lib=Library()
    f.device=lib.add(48,b"\x04\x01\x05_sans\0\0")
    def shape(c,*paths):return lib.shape(c,*paths)
    def field(s,w,h,pt,c,align=0):return lib.field(s,w,h,pt,c,align=align)
    def clip(*parts):return lib.clip([b"".join(move(i+1,*p) for i,p in enumerate(parts))])
    def gradient(stops,w,h):
        def pixel(x,y):
            k=y*4
            for (a,c),(b,d) in zip(stops,stops[1:]):
                if k<=b:
                    t=(k-a)/(b-a)
                    return tuple(round(l*(1-t)+r*t) for l,r in zip(bytes.fromhex(c),bytes.fromhex(d)))+(255,)
            raise ValueError(k)
        img=lib.bitmap(w//4,h//4,pixel)
        return lib.shape(b"\x41"+u16(img)+matrix(sx=80,sy=80),box(0,0,w,h))
    def sky(day):
        stops=[(0,"303765"),(165,"ad566f"),(296,"ffb270"),(302,"8a526b"),(444,"252b48")] if day else [
            (0,"090f2b"),(130,"183664"),(243,"3b7796"),(296,"80b8bd"),(302,"245577"),(444,"0c1a33")]
        parts=[(gradient(stops,880,444),)]
        rnd=Random(704)
        if not day:
            stars=[[],[],[]]
            for i in range(140):
                x,y=rnd.randint(20,860),rnd.randint(12,246)
                if x<350 and y<120:continue
                r=rnd.choice([0.65,0.8,1,1.35])
                stars[i%3].append([(x-r,y),(x,y-1.6*r),(x+r,y),(x,y+1.6*r)])
            for c,points in zip(("fff2bfa0","f7feff64","ffffffcc"),stars):
                parts.append((shape(c,*points),))
        x,y=(675,203) if day else (687,110)
        for i in range(9,0,-1):
            parts.append((shape("ffdd9a09" if day else "fff1bf06",ring(x,y,42+i*10)),))
        parts.append((shape("fff1ae" if day else "fff4d6",ring(x,y,48 if day else 38)),))
        if not day:
            parts.append((shape("eadcb850",ring(x-14,y+10,9),ring(x-4,y-12,5),ring(x+8,y+15,4)),))
        for i in range(9):
            x0=rnd.randint(380,850)
            y0=rnd.randint(146,244)
            parts.append((shape("ffcaa633" if day else "96bace33",
                [(x0-85,y0),(x0-20,y0-3),(x0+28,y0-3),(x0+79,y0),(x0+11,y0+2)]),))
        for i,color in enumerate(("674f6d","453959","25273e") if day else ("416786","284966","193752")):
            points=[(t,round(250+19*i+16*sin(t/49+i*3)+rnd.randint(-9,9))) for t in range(0,881,16)]
            points=[(a,min(298,b)) for a,b in points]
            parts.append((shape(color,points+[(880,302),(0,302)]),))
        for i in range(7):
            lines=[]
            for _ in range(32):
                y0=rnd.randint(304,443)
                x0=rnd.randint(0,880)
                lines.append(box(x0,y0,rnd.randint(9,64),rnd.uniform(0.6,1.7)))
            parts.append((shape(("fcad7c28" if day else "89cddd22") if i%2 else "0d17333d",*lines),))
        for i in range(4):
            glints=[]
            for j in range(16):
                y0=306+(i+j*4)*2
                delta=int((y0-295)/2)
                glints.append(box(x+rnd.randint(-delta,delta)-25,y0,rnd.randint(8,56),1.3))
            parts.append((shape("ffd89785" if day else "e1f1df73",*glints),))
        return clip(*parts)

    # The beacon rotates about its own registration point at the lamp.
    night,dawn=sky(False),sky(True)
    beam=clip(*[(shape(c,[(0,-3),(675,-r),(675,r),(0,3)]),)
                for c,r in (("ffe09f29",78),("ffe6a42c",60),("ffedb535",40),("fff5cd22",18))])
    glow=clip(*[(shape(c,ring(0,0,r)),) for r,c in
            ((76,"ffc1580c"),(60,"ffc15812"),(46,"ffc1581b"),(32,"ffbd4139"),(24,"ffdb6890"),(14,"fff2a9"),(8,"fffce1"))])
    coast=clip(
        (shape("11203c",[(0,322),(45,292),(89,295),(108,280),(139,294),(164,293),(226,328),(351,331),
                        (373,351),(421,358),(447,384),(510,400),(527,424),(616,444),(0,444)]),),
        (shape("283957",[(0,329),(138,314),(207,324),(282,312),(342,330),(389,366),(271,357),
                        (231,378),(167,343),(38,357)]),),
        (shape("0a142b",[(0,358),(101,338),(181,367),(270,350),(280,369),(373,376),(402,390),
                        (312,395),(201,422),(201,444),(0,444)]),),
        (shape("32435b",[(172,367),(271,351),(229,370),(188,386)],[(338,398),(412,388),(471,410),(427,408)]),),
        (shape("0d1932",[(701,429),(740,414),(770,415),(800,386),(830,393),(880,354),(880,444),(669,444)]),),
        (shape("081127",[(757,444),(805,410),(850,396),(869,371),(880,369),(880,444)]),))
    tower=clip(
        (shape("f9dbad",[(-25,-6),(25,-6),(43,152),(-43,152)]),),
        (shape("92a8b7",[(-25,-6),(-3,-6),(-6,152),(-43,152)]),),
        (shape("405472",[(-25,-6),(-14,-6),(-23,152),(-43,152)]),),
        (shape("d85c48",[(-29,31),(29,31),(34,70),(-34,70)]),),
        (shape("823e54",[(-29,31),(-4,31),(-5,70),(-34,70)]),),
        (shape("182844",box(-32,10,64,7),box(-36,0,72,6),box(-48,148,96,7),
               box(-19,-35,38,35),box(-5,84,10,16,4),box(-10,119,20,29,6)),),
        (shape("f6b555",box(-12,-29,24,21),box(-2,87,5,10,2),box(1,124,6,18)),),
        (shape("0d1935",box(-37,-18,74,2),box(-36,-17,2,19),box(34,-17,2,19),
               box(-27,-17,2,19),box(25,-17,2,19),box(-25,-36,50,4),box(-1,-67,2,23)),),
        (shape("e9694c",[(-25,-36),(0,-55),(25,-36)],ring(0,-66,3)),),
        (shape("7b3850",[(-25,-36),(0,-55),(-10,-36)]),))
    power=clip((shape("ffe1a1",box(0,0,178,52,25)),),
               (shape("17304b",ring(33,26,10),ring(33,26,7)),),
               (shape("ffe1a1",box(30,12,6,9)),),(shape("17304b",box(32,14,2,11)),))
    power=lib.clip([move(1,power)+named(2,field("灯光",119,32,17,"142541",2),44,13,"caption")])
    palette=clip((shape("40506c",box(0,0,161,52,25)),),(shape("182640",box(1,1,159,50,24)),),
                 (shape("ffdd9b",ring(32,26,7),*[box(31+12*cos(i*tau/8),25+12*sin(i*tau/8),2,2) for i in range(8)]),),
                 (field("切换天色",100,32,17,"f0f5ff",2),47,13))
    # Reserve depth 2 for dawn. Only the historical regression case reuses 1.
    dz=int(separate_skies)
    root=tag(43,b"night\0")+move(1,night)
    root+=named(2+dz,beam,293,164,"beam")+move(3+dz,coast)+move(4+dz,tower,293,183)
    root+=named(5+dz,glow,293,164,"glow")
    root+=move(6+dz,field("月岬灯塔",210,56,35,"ffefd3"),45,33)
    root+=move(7+dz,field("C A P E    L U N A    /    0 7",252,24,12,"b1c5df"),47,90)
    root+=move(8+dz,shape("12203899",box(760,34,77,35,17)))
    root+=named(9+dz,field("——",75,28,15,"f9e5ba",2),761,40,"season")
    root+=move(10+dz,shape("101b31",box(0,444,880,96)))
    root+=move(11+dz,shape("51617c",box(0,444,880,1)))
    root+=named(12+dz,power,42,466,"power")
    root+=named(14,field("—",130,32,15,"e8edf7"),251,479,"count")
    root+=move(15,shape("40506c",box(384,481,1,22)))
    root+=move(16,field("按空格键也能开关灯光",240,30,15,"a4b9d4"),414,479)
    root+=named(17,palette,677,466,"palette")
    second=tag(43,b"dawn\0")+tag(28,u16(1))+move(1+dz,dawn)
    body=rect(0,0,880*20,540*20)+u16(24*256)+u16(2)+tag(69,u32(8))+tag(9,bytes.fromhex("101b31"))
    body+=b"".join(lib.defs)+tag(82,u32(1)+b"lighthouse\0"+abc)+tag(76,u16(1)+u16(0)+b"Lighthouse\0")
    body+=root+tag(1)+second+tag(1)+tag(0)
    return b"FWS\x0a"+u32(len(body)+8)+body

if __name__=="__main__":
    import argparse
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--same-depth", type=Path, metavar="DIR",
                        help="Only generate the historical same-depth.swf in DIR")
    args=parser.parse_args()
    if args.same_depth is not None:
        args.same_depth.mkdir(parents=True,exist_ok=True)
        (args.same_depth/"same-depth.swf").write_bytes(movie(program(),separate_skies=False))
        raise SystemExit(0)

    dest=Path("examples/月岬灯塔.swf")
    dest.parent.mkdir(exist_ok=True)
    dest.write_bytes(movie(program()))
    fixtures=Path(".build/fixtures")
    fixtures.mkdir(parents=True,exist_ok=True)
    for case in ("graphics","limits"):
        body=rect(0,0,1600,800)+u16(24*256)+u16(1)+tag(69,u32(8))+tag(9,b"\xff\xff\xff")
        body+=tag(72,program(case))+tag(76,u16(1)+u16(0)+b"Drawing\0")+tag(1)+tag(0)
        (fixtures/(case+".swf")).write_bytes(b"FWS\x09"+u32(len(body)+8)+body)
