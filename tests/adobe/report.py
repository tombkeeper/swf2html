"""Offline report. Embed selected original screenshots and scalar observations only."""
import base64
import json
import sys
from pathlib import Path

from compare import WORK, ROOT, refbytes


def url(raw,mime):
    return "data:image/"+mime+";base64,"+base64.b64encode(raw).decode("ascii")


def build():
    results=json.loads((WORK/"result.json").read_bytes())
    for r in results:
        s=r["case"]
        mid=s["id"]
        pairs=[]
        def add(key,label,html):
            raw=refbytes(f"{mid}/{label}.jpg")
            canvas=(WORK/"browser"/mid/(str(html)+".png")).read_bytes()
            pairs.append([key,url(raw,"jpeg"),url(canvas,"png")])
        for shot in r["loading"]["shots"]:
            add(f'片头 · 匹配帧 {shot["frame"]}',shot["label"],f'intro-{shot["frame"]}')
        add("等待开始","idle","idle")
        add("移出后松开","cancel","cancel")
        rows=r["rows"][:r["stats"]["n"]]
        show=[rows[int(len(rows)*q)] for q in (.04,.24,.48,.72,.89)]
        show.append(max(rows,key=lambda x:x["over"]))
        for row in sorted({x["label"]:x for x in show}.values(),key=lambda x:x["t"]):
            add(f'{row["t"]:.1f} 秒 · 匹配帧 {row["frame"]}',row["label"],row["frame"])
        add("片尾停止","last","real-last")
        if "replay" in r["ui"]:
            add("重播后","replay",r["replayFrame"])
        r["pairs"]=pairs
    data={"results":results,"build":json.loads((WORK/"build.json").read_bytes()),
          "ref":"本地采集" if "--live" in sys.argv else "归档采集"}
    enc=json.dumps(data,ensure_ascii=False,separators=(",",":"),allow_nan=False).replace("<","\\u003c")
    dst=ROOT/".build/reports/Adobe-实测对照.html"
    dst.parent.mkdir(parents=True,exist_ok=True)
    dst.write_text(Path(__file__).with_name("report.html").read_text(encoding="utf8").replace("/*REPORT_DATA*/",enc),encoding="utf8")
    print(dst)


if __name__=="__main__":
    build()
