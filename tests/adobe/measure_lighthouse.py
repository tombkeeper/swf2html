"""Read the two screenshot series taken at 175% and measure the visible stage.
Use the Adobe client area's x=1,y=90 bounds for this window configuration.
All measurements are on decoded image arrays. Source screenshots stay untouched.
"""
import json
from pathlib import Path

import numpy as np
from PIL import Image

data=Path(".build/adobe32")
def read(key, html=False):
    name=("html-"+key+".png") if html else (key+".jpg")
    with Image.open(data/name) as image:
        rgb=np.asarray(image.convert("RGB"),dtype=np.int16)
    if not html:
        assert rgb.shape==(1035,1542,3)
        rgb=rgb[90:1035,1:1541]
    assert rgb.shape==(945,1540,3)
    return rgb

def stat(name):
    # Two-pixel inset prevents recording the window border as a scene error.
    d=np.abs(read(name)-read(name,True))[2:-2,2:-2]
    return [round(float(d.mean()),3),round(float(100*(d.max(axis=2)>40).mean()),3)]

def boxes(html):
    a=read("off",html)
    result={}
    for name,x0,y0,x1,y1,threshold in [
        ("title",60,45,360,145,143),("subtitle",60,150,370,202,110),
        ("power",174,824,346,899,-100),("counter",425,814,620,901,110),
        ("key",710,815,1025,900,110),("palette",1280,813,1435,902,120),
        ("badge",1340,65,1460,115,120)]:
        layer=a[y0:y1,x0:x1,:2].mean(2)
        y,x=np.where(layer>threshold if threshold>0 else layer<-threshold)
        result[name]=[int(x0+x.min()),int(y0+y.min()),int(x.max()-x.min()+1),int(y.max()-y.min()+1)]
    return result

def angle(rgb,off):
    # For each vertical transect, find the centre of the strip of extra
    # warm light. Only sample to the right of the halo and left of the moon.
    diff=(rgb[:394,744:975:4,0]-off[:394,744:975:4,0])
    valid=diff>23
    lo=valid.argmax(axis=0)
    hi=valid.shape[0]-1-valid[::-1].argmax(axis=0)
    y=(lo+hi+1)/2-164*1.75
    x=np.arange(744,975,4)+0.5-293*1.75
    return float(np.median(np.degrees(np.arctan2(y,x))))

def series(html):
    name="html-sweep" if html else "sweep"
    log=json.loads((data/(name+".json")).read_text())
    off=read("off",html)
    angles=np.array([angle(read("sweep"+str(row[0]),html),off) for row in log])
    ts=np.array([(r[1]+r[2])/2000 for r in log])
    ts-=ts[0]
    def fit(period):
        t=ts*2*np.pi/period
        m=np.column_stack([np.ones_like(t),np.cos(t),np.sin(t)])
        coeff=np.linalg.lstsq(m,angles,rcond=None)[0]
        return np.mean((m@coeff-angles)**2),coeff
    period=min(np.arange(6,20,0.01),key=lambda v:fit(v)[0])
    mse,(center,c,s)=fit(period)
    return dict(period=round(float(period),2),center=round(float(center),2),
                amp=round(float(np.hypot(c,s)),2),rms=round(float(np.sqrt(mse)),2),
                samples=np.column_stack([ts,angles]).round(3).tolist())

if __name__=="__main__":
    result={k:stat(k) for k in ("off","dawn","back")}
    for html,key in [(False,"adobe"),(True,"edge")]:
        result[key]=dict(boxes=boxes(html),**series(html))
        print(key)
        for stage in ["off","dawn","back","select","return-hold"]:
            a=read(stage,html)
            print(stage,"sky",a[342:352,710:720].mean((0,1)).round(1),"lamp",a[286,512])
    (data/"metrics.json").write_text(json.dumps(result,indent=2))
    print(result)
