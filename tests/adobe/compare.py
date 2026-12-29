"""Measure a live capture or the local Adobe oracle, without invoking the player."""
import io
import json
import sys
import zipfile
from pathlib import Path

import numpy as np
from PIL import Image
from prepare import ROOT, WORK, CASES, source, digest, scene_json

BASELINES = ROOT / "tests/baselines/adobe"
GOLD = BASELINES / "adobe32.zip"
PLAYER = "a4b333ac1da12026989549015303d82231982838bccfb544ba5fd188746066f0"


def require(cond,msg):
    if not cond:
        raise ValueError(msg)


def refbytes(name):
    if "--live" in sys.argv:
        return (WORK/"live"/name).read_bytes()
    with zipfile.ZipFile(GOLD) as z:
        return z.read(name)


def metrics(x):
    return [round(float(a),3) for a in np.percentile(x,[50,95,100])]


def picture(raw, size, adobe=False):
    im=Image.open(io.BytesIO(raw))
    w,h=size
    if adobe:
        require(im.size==(w+2,h+90),f"Adobe viewport changed: {im.size}")
        im=im.crop((1,90,w+1,h+90))
    require(im.size==size,f"Expected {size}, got {im.size}")
    return im.convert("RGB")


def thumb(im):
    return np.asarray(im.resize((60,40),Image.Resampling.BOX),dtype=np.float32)


def distance(a,b):
    # Equal bounds for every screenshot, including the cursor and any JPEG edges.
    diff=np.abs(np.asarray(a,dtype=np.int16)[2:-2,2:-2]-np.asarray(b,dtype=np.int16)[2:-2,2:-2])
    return round(float(diff.mean()),3),round(float(100*(diff.max(axis=2)>40).mean()),3)


def align_audio(peaks,html,duration):
    # Zero denotes mouse release on the page and completed mouse input on desktop.
    # Use maxima in fixed 50ms bins, then fit one lag per non-overlapping 5s segment.
    def bins(data):
        t,v=np.asarray(data,dtype=float).T
        require(t[0]<=100 and t[-1]>=duration-120 and (np.diff(t)>=0).all(),"Missing audio coverage")
        require(np.isfinite(v).all() and np.min(v)>=0 and np.max(v)<=1.001,"Invalid levels")
        grid=np.arange(0,int(duration//50)*50,10)
        levels=np.interp(grid,t,v).reshape(-1,5).max(1)
        # Never score interpolated meter dropouts as observed audio.
        interval=np.diff(t)[np.clip(t.searchsorted(grid)-1,0,len(t)-2)]
        missing=(interval.reshape(-1,5)>60).any(1)
        levels[missing]=np.nan
        require(missing.mean()<.08 and np.nanmax(levels)>.01,"Incomplete audio coverage")
        return levels,round(float(interval.max()),1)
    x,gap1=bins(peaks)
    y,gap2=bins(html)
    def score(a,b):
        valid=np.isfinite(a+b)
        if valid.mean()<.7:
            return 0.
        a,b=a[valid],b[valid]
        if min(a.std(),b.std())<.003:
            return 0.
        return round(float(np.corrcoef(a,b)[0,1]),3)
    def fit(start,end):
        def pair(k):
            lo,hi=max(start,-k),min(end,len(y)-k)
            return score(x[lo:hi],y[lo+k:hi+k])
        r,k=max((pair(k),k) for k in range(-12,13))
        return [start/20,end/20,pair(0),r,k*50]
    blocks=[]
    for start in range(0,len(x),100):
        if start+100<len(x)<start+140:
            blocks.append(fit(start,len(x)))
            break
        blocks.append(fit(start,min(start+100,len(x))))
    return dict(blocks=blocks,globalFit=fit(0,len(x)),maxGap=[gap1,gap2],
                medianR=metrics([b[3] for b in blocks])[0],mean=[round(float(np.nanmean(k)),3) for k in [x,y]],
                coverage=[round(float(np.isfinite(v).mean()*100),2) for v in (x,y)],
                curves=[[round(float(y),3) if np.isfinite(y) else None for y in v] for v in (x,y)])


def windows(spec,starts):
    """Account for every start. A replacement requires an explicit stop in the same window."""
    spans=[(spec["first"],spec["gaps"][0][0]-1),
           (spec["gaps"][0][1]+1,spec["gaps"][1][0]-1),
           (spec["gaps"][1][1]+1,spec["last"])]
    streams=[s for s in starts if s["duration"]>15]
    first=[]
    previous=None
    for event in streams:
        n=event["frame"]
        index=next((i for i,(lo,hi) in enumerate(spans) if lo<=n<=hi),-1)
        require(index>=0,"Stream in silent window")
        when=event["args"][0]
        if previous:
            t,offset,length=previous["args"]
            require(min(previous.get("stop",t+length),t+length)<=when+.00001,"Overlapping streams")
        if index==len(first):
            first.append(n)
        else:
            require(index==0 and len(first)==1 and n<=spec["first"]+2 and previous and
                    "stop" in previous and previous["stop"]<=when and
                    0<=when-previous["args"][0]<=.2 and len(streams)==4,
                    "Unexpected stream restart")
        previous=event
    return first,len(streams)-len(first)


def repeat_audio(s,peaks,html,duration):
    # A new audio session on Windows can be reported after the click (127 ms
    # on meal). Compare a common interval, with no fabricated leading silence.
    data=(BASELINES / "adobe32-sync.json").read_bytes()
    require(digest(data)=="b4f6dc1f1e851b1626b638cfd16034a0f213fd7ab7f9aca852a938e3c45b39d9",
            "Changed Adobe session data")
    trace=json.loads(data)[s["id"]]
    require(trace["player"]==PLAYER and trace["sha256"]==digest(source(s)),"Wrong audio source")
    def later(p):
        return [[t-250,v] for t,v in p if t>=200]
    def match(p):
        fit=align_audio(later(trace["peaks"]),later(p),duration-250)
        return {k:fit[k] for k in ("globalFit","medianR","coverage","blocks")}
    return dict(html=match(html),reference=match(peaks))


def compare(s):
    name=s["id"]
    base=WORK/"browser"/name
    def ref(label):
        return refbytes(f"{name}/{label}")
    log=json.loads(ref("capture.json"))
    require(log["exeHash"]==PLAYER and log["swfHash"]==digest(source(s)) and log["id"]==name,"Wrong reference")
    meta=json.loads((base/"atlas.json").read_bytes())
    rt=json.loads((base/"real.json").read_bytes())
    require(meta["version"]==rt["version"],"Different browser builds")
    fps=s["fps"]
    first,last=s["first"],s["last"]
    width,height=[int(s[k]*1.75+.5) for k in ["width","height"]]
    def web(label):
        return picture((base/f"{label}.png").read_bytes(),(width,height))
    frameids=np.arange(first,last+1)
    atlas=np.stack([thumb(web(n)) for n in frameids])
    shots={o["label"]:o for o in log["shots"]}
    require(len(shots)==len(log["shots"]),"Duplicate sample labels")
    def desktop(label):
        data=ref(label+".jpg")
        require(digest(data)==shots[label]["hash"],f"Capture mismatch {name}/{label}")
        return picture(data,(width,height),True)
    def delta(label,target):
        return distance(desktop(label),web(target))
    # Use the time prediction only to break close ties between indistinguishable holds.
    def match(label,seconds,head=False):
        im=desktop(label)
        scores=np.abs(atlas-thumb(im)).mean(axis=(1,2,3))
        if head:
            scores=scores[:int(fps*2)]
        nearest=np.flatnonzero(scores<=scores.min()+.035)
        pos=int(nearest[np.argmin(abs(nearest-seconds*fps))])
        unique=bool(np.max(np.abs(np.flatnonzero(scores<=scores.min()+.35)-pos))<=2)
        frame=first+pos
        avg,pct=distance(im,web(frame))
        return dict(label=label,t=round(seconds,3),frame=frame,unique=unique,
                    shift=round((pos/fps-seconds)*1000),mae=avg,over=pct)
    start=log["play"]["end"]
    rows=[]
    for label,o in shots.items():
        if label.startswith("p") and label[1:].isdigit():
            rows.append(match(label,((o["t0"]+o["t1"])*.5-start)/1000))
    duration=(last-first)/fps
    require(len(rows)>=60 and rows[0]["t"]<1 and rows[-1]["t"]>=duration+1,"Incomplete trace")
    require(max(np.diff([r["t"] for r in rows]))<1.8,"Missing screenshots")
    ui={label:delta(label,label) for label in ("idle","cancel","last")}
    ui["held"]=delta(rows[-1]["label"],"last")
    ui["realtime"]=delta("last","real-last")
    # A fresh live record should include replay. In the first meal session the
    # recorder transport closed AFTER flushing last, so a separate UI observation is recorded.
    if "replay" in shots:
        if s["replayed"]==s["menu"]:
            ui["replay"]=delta("replay","replay")
        else:
            replay=match("replay",(shots["replay"]["t0"]-log["replay"]["end"])/1000,True)
            ui["replay"]=[replay["mae"],replay["over"]]
    elif name=="meal":
        observation=json.loads(ref("replay-observation.json"))
        require(observation["observed"]=="PLAY" and observation["after"]==shots["last"]["hash"]
                and 0<observation["begin"]-shots["last"]["t1"]<120000,"No replay evidence")
    else:
        raise ValueError("Missing replay evidence")
    # Adobe's first shot is made 1.6s after Open. The optional second
    # timestamp is relative to the first. Do not match against the menu.
    intro=[]
    for label in ("menu","ready"):
        if label not in shots:
            continue
        target=1.6+(shots[label]["t0"]-shots["menu"]["t0"])/1000
        im=desktop(label)
        target_image=thumb(im)
        def score(n):
            return np.abs(target_image-thumb(web(f"intro-{n}"))).mean(),abs((n-1)/fps-target)
        frame=min((n for n in range(1,s["exit"]-1) if abs((n-1)/fps-target)<=1.5),key=score)
        m,p=distance(im,web(f"intro-{frame}"))
        intro.append(dict(label=label,frame=frame,mae=m,over=p))
    trace=rt["intro"]
    menu_time=next(t for n,t,*_ in trace if n==s["menu"])
    initial=dict(shots=intro,start=trace[0][0],menuSeconds=round((menu_time-trace[0][1])/1000,3),
                 expected=(s["menu"]-2)/fps)
    initial["sound"]=next(item for item in json.loads((WORK/"opening.json").read_bytes()) if item["id"]==name)
    active=[r for r in rows if r["t"]<duration]
    markers=[r for r in active if r["unique"]]
    require(len(markers)>10,"Insufficient unambiguous animation landmarks")
    slope,intercept=np.polyfit([r["t"] for r in markers],[r["frame"] for r in markers],1)
    periods=[r["t"] for r in rows if r["frame"]==last]
    fp=json.loads(ref("meter.json"))["peaks"]
    observed=[[t-start,v] for t,v in fp]
    audio=align_audio(observed,rt["peaks"],duration*1000)
    audio["repeat"]=repeat_audio(s,observed,rt["peaks"],duration*1000)
    audio["starts"]=len(rt["starts"])
    audio["preClick"]=len(rt.get("preClick",[]))
    audio["streams"],audio["restart"]=windows(s,rt["starts"])
    # Anchor at the first scheduled MP3 sample, not at a JS callback.
    # Late starts advance the seek offset by exactly the elapsed frame time.
    page=(WORK/"offline"/Path(s["file"]).with_suffix(".html")).read_bytes()
    track=json.loads(scene_json(page))["track"]
    def origin(event):
        when,offset,_=event["args"]
        n=event["frame"]
        return when-offset+track["offsets"][n-1]/track["rate"]-(n-first)/fps
    origins=[origin(event) for event in rt["starts"] if event["duration"]>15]
    require(len(origins)>0,"Missing audio clock anchor")
    visible=[(n,t,at) for n,t,at,state in rt["audioFrames"] if first<=n<=last and state=="running"]
    require(visible and visible[0][0]==first and visible[-1][0]==last and len(visible)>=.97*(last-first+1),
            "Incomplete frame/audio clock trace")
    audio["phase"]=metrics([abs((at-origins[0]-(n-first)/fps)*1000) for n,_,at in visible])
    audio["spread"]=round((max(origins)-min(origins))*1000,3)
    audio["gaps"]=[]
    for lo,hi in s["gaps"]:
        a,b=int((lo-first)/fps*20),int((hi+1-first)/fps*20)
        audio["gaps"].append([lo,hi,*[round(float(np.nanmean(np.array(x[a:b],dtype=float))),3) for x in audio["curves"]]])
    rf=[v for v in rt["frames"] if v[1]>=first]
    require(rf[-1][1]==last and all(b[1]>a[1] for a,b in zip(rf,rf[1:])),"Invalid browser trace")
    stats=dict(mae=metrics([r["mae"] for r in active]),over=metrics([r["over"] for r in active]),
             shift=metrics([abs(r["shift"]) for r in markers]),fps=round(float(slope),3),
             htmlFps=round((rf[-1][1]-rf[0][1])*1000/(rf[-1][0]-rf[0][0]),3),
             htmlEnd=rf[-1][0]/1000,htmlCount=len(rf),markers=len(markers),n=len(active),
             firstLast=periods[0] if periods else None,
             captureMs=metrics([o["t1"]-o["t0"] for o in shots.values()]),
             clickMs=log["play"]["end"]-log["play"]["begin"])
    print(name,stats,"\nUI",ui,"opening",initial,"\naudio",{k:v for k,v in audio.items() if k not in ("curves","repeat")})
    print("largest visual deviations",sorted(active,key=lambda x:-x["over"])[:3])
    return dict(case=s,rows=rows,ui=ui,stats=stats,meta=meta,audio=audio,loading=initial,
                replayFrame=replay["frame"] if "replay" in shots and s["replayed"]!=s["menu"] else "replay")


def failures(result):
    s,stats,audio,ui=[result[k] for k in ("case","stats","audio","ui")]
    loading=result["loading"]
    repeat=audio["repeat"]["html"]
    checks={
        "repeat":repeat["medianR"]>=.6 and repeat["globalFit"][3]>=.5
                 and max(abs(b[4]) for b in repeat["blocks"])<=400,
        "opening":loading["start"]==result["meta"]["initial"]==1 and bool(loading["shots"])
                  and all(x["mae"]<=6 and x["over"]<=6 for x in loading["shots"])
                  and abs(loading["menuSeconds"]-loading["expected"])<=.75,
        "sync":audio["phase"][1]<=50 and audio["spread"]<=10 and audio["restart"]==0,
        "visual":stats["mae"][1]<=6 and stats["over"][1]<=6 and stats["over"][2]<=10,
        "interaction":all(m<=6 and p<=6 for m,p in ui.values()),
        "progress":stats["shift"][1]<=500 and stats["firstLast"] is not None
                   and abs(stats["firstLast"]-(s["last"]-s["first"])/s["fps"])<=1.5,
        "speed":all(abs(stats[k]/s["fps"]-1)<.03 for k in ("fps","htmlFps")),
        "presentation":stats["htmlCount"]>=.97*(s["last"]-s["first"]+1),
        "audio":audio["medianR"]>=.6 and audio["globalFit"][3]>=.5
                and max(abs(b[4]) for b in audio["blocks"])<=400,
        "scheduling":audio["streams"]==[s["first"]]+[hi+1 for lo,hi in s["gaps"]],
        "events":all(min(a,b)>.01 for lo,hi,a,b in audio["gaps"]),
    }
    return [k for k,v in checks.items() if not v]


if __name__=="__main__":
    status=json.loads((WORK/"capture-status.json").read_bytes())
    manifest=json.loads((WORK/"build.json").read_bytes())
    require(status["completed"] and status["build"]==manifest,"Last capture incomplete. Run tests/compare-adobe.ps1 again.")
    for k,v in manifest.items():
        file=Path(k).with_suffix(".html")
        require(digest((WORK/"offline"/file).read_bytes())==v["new"],"Export changed since capture")
    if "--live" not in sys.argv:
        require(digest(GOLD.read_bytes())=="3088af05994fb79bcd7e836def831e720f759bc997077ff3462aaddffa3b1df4",
                "Archive has changed. Review the Adobe evidence first.")
    results=[compare(s) for s in CASES]
    for r in results:
        r["failures"]=failures(r)
    (WORK/"result.json").write_text(json.dumps(results,ensure_ascii=False,indent=1,allow_nan=False),encoding="utf8")
    changed=[k for k,v in manifest.items() if not v["equal"]]
    failed=[(r["case"]["id"],r["failures"]) for r in results if r["failures"]]
    if failed or changed:
        print(f"Review required: checks={failed} changed exports={changed}")
        sys.exit(3)
    print("PASS comparison limits. Inspect preloader and audio offsets in the report.")
