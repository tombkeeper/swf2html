"""Read only Adobe's Windows audio session peak. No microphone, PCM, or volume changes."""
import ctypes as c
import json
import sys
import time
import uuid
from contextlib import ExitStack
from pathlib import Path

from prepare import ROOT, WORK

P, U, F = c.c_void_p, c.c_uint32, c.c_float
ref = c.byref
ole = c.OleDLL("ole32")


def guid(s):
    return (c.c_ubyte*16).from_buffer_copy(uuid.UUID(s).bytes_le)


def call(obj, index, args=(), values=()):
    fn = c.cast(obj,c.POINTER(c.POINTER(P)))[0][index]
    result = c.WINFUNCTYPE(c.c_long,P,*args)(fn)(obj,*values)
    if result < 0:
        raise OSError(f"COM method {index}: HRESULT {result & 0xffffffff:08x}")


def ptr(stack,obj,index,args=(),values=()):
    out=P()
    call(obj,index,(*args,P),(*values,ref(out)))
    if not out.value:
        raise RuntimeError("missing COM interface")
    stack.callback(call,out,2)
    return out


def query(stack,obj,iid):
    return ptr(stack,obj,0,[P],[ref(guid(iid))])


def is_player(pid):
    k=c.WinDLL("kernel32")
    k.OpenProcess.restype=P
    handle=k.OpenProcess(0x1000,False,pid)
    if not handle:
        return False
    try:
        buf=c.create_unicode_buffer(4096)
        if not k.QueryFullProcessImageNameW(P(handle),0,buf,ref(U(len(buf)))):
            return False
        return Path(buf.value)==ROOT/"tools/flashplayer32_0r0_465_win_sa.exe"
    finally:
        k.CloseHandle(P(handle))


def manager(stack):
    ole.CoInitializeEx(None,0)
    stack.callback(ole.CoUninitialize)
    enum=P()
    ole.CoCreateInstance(ref(guid("bcde0395-e52f-467c-8e3d-c4579291692e")),None,1,
                         ref(guid("a95664d2-9614-4f35-a746-de8db63617e6")),ref(enum))
    stack.callback(call,enum,2)
    device=ptr(stack,enum,4,[U,U],[0,1])
    return ptr(stack,device,3,[P,U,P],[ref(guid("77aa99a0-1bd6-484f-8bc7-2c654c9a9b6f")),23,None])


def find(stack,mgr):
    with ExitStack() as tmp:
        sessions=ptr(tmp,mgr,5)
        count=U()
        call(sessions,3,[P],[ref(count)])
        matches=[]
        for i in range(count.value):
            ctl=ptr(tmp,sessions,4,[U],[i])
            s=query(tmp,ctl,"bfb7ff88-7239-4fc9-8fa2-07c950be9c6d")
            pid=U()
            call(s,14,[P],[ref(pid)])
            if is_player(pid.value):
                state=U()
                call(ctl,3,[P],[ref(state)])
                if state.value!=2:
                    matches.append((state.value,ctl,pid.value))
        if matches:
            _,ctl,pid=max(matches,key=lambda row:row[0])
            return query(stack,ctl,"c02216f6-8c67-4b5b-9d00-d008e73e0064"),pid
    return None,None


def meter(case, seconds):
    folder=WORK/"live"/case
    folder.mkdir(parents=True,exist_ok=True)
    output=folder/"meter.json"
    with ExitStack() as stack:
        mgr=manager(stack)
        deadline=time.perf_counter()+seconds
        peak=F()
        rows=[]
        meter=None
        while time.perf_counter()<deadline:
            if not meter:
                meter,pid=find(stack,mgr)
                if not meter:
                    time.sleep(.05)
                    continue
                print("Player audio session found",pid,flush=True)
            call(meter,3,[P],[ref(peak)])
            rows.append([round(time.time()*1000),round(peak.value,6)])
            time.sleep(.009)
        if not rows:
            raise RuntimeError("No Adobe session on default multimedia device")
        print(len(rows),"peak measurements; maximum",max(r[1] for r in rows))
        if seconds>5:
            output.write_text(json.dumps({"pid":pid,"peaks":rows},separators=(",",":")),encoding="utf-8")


if __name__=="__main__":
    if len(sys.argv)!=3 or sys.argv[1] not in ["onion","meal"]:
        sys.exit("usage: meter.py onion|meal seconds")
    meter(sys.argv[1],float(sys.argv[2]))
