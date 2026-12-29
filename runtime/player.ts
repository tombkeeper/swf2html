"use strict";
// build.rs wraps the player's translated literals in ui(). Never translate
// movie text, including labels and messages from ActionScript.
const chinese = /^zh(?:[-_]|$)/i.test(navigator.language || navigator.languages?.[0] || "");
function ui(zh:string, en:string) { return chinese ? zh : en }
document.documentElement.lang = ui("zh-CN", "en");
type RGBA = [number, number, number, number];
type Matrix = [number, number, number, number, number, number];
type Tint = [number, number, number, number, number, number, number, number];
type Gradient = {matrix: Matrix, radial: boolean, focus: number, stops: [number, RGBA][]};
type Paint = RGBA | Gradient | BitmapFill;
type Drawing = {path: number[], paint: Paint, width: number|null, target?: Drawing};
type Instance = [depth:number, id:number, matrix:Matrix, tint:Tint|null, ratio:number, mask:number, born:number];
type Part = [depth:number, id:number, matrix:Matrix, tint:Tint, flags:number];
type Sound = {mp3:string, rate:number, seek:number, count:number};
type Stream = {mp3:string, rate:number, windows:[number,number,number][], offsets:(number|null)[]};
type Cue = {id:number, kind:number, start:number, end:number|null, loops:number, env:[number,number,number][]};
type Transport = "play"|"stop"|"silence"|{frame:number}|{external:string}|{label:string}|{step:number};
type Action = Transport|{program:Instruction[]};
type Button = {parts:Part[], events:[number,Action[]][], audio?:Record<number,Cue|null>};
type Frame = [(Instance|[number])[], Cue[], Action[]];
type Scene = {
    width:number, height:number, fps:number, origin:[number,number], background:RGBA,
    shapes:Record<number,Drawing[]>, clips:Record<number,Frame[]>, buttons:Record<number,Button>,
    sounds:Record<number,Sound>, track:Stream|null, timeline:Frame[], streams?:Record<number,Stream>,
    fonts?:Record<number,FontData>,fields?:Record<number,Field>,text?:Record<number,StaticText>,
    images?:Record<number,string>,labels?:Record<number,Record<string,number>>,
    warnings?:string[],warningsEn?:string[],
    avm2?:AS3Data
};
// @include scene.ts
const canvas = document.querySelector("canvas")!;
const startControl = document.querySelector<HTMLTemplateElement>("#start-control");
startControl?.content.querySelector("button")?.setAttribute("aria-label","播放");
// Commit only completed frames. A failed top-level draw leaves the last frame visible.
const surface = document.createElement("canvas");
const ctx = surface.getContext("2d", {alpha:false})!;
const screen = canvas.getContext("2d", {alpha:false})!;
const notice = document.getElementById("notice")!;
let noticeTimeout = 0;
function message(text:string) {
    notice.textContent = text;
    notice.hidden = false;
    clearTimeout(noticeTimeout);
    noticeTimeout = window.setTimeout(() => notice.hidden = true, 5000);
}

// A looping timeline must not flood the console. Record the first affected frame.
const reported=new Set<string>();
function fault(scope:string, cause:unknown) {
    const key=(scope+" · "+String(cause)).slice(0,320);
    if (reported.has(key) || reported.size>=32) return;
    reported.add(key);
    canvas.dataset.faults=String(reported.size);
    console.warn("SWF 第 "+(root.frame+1)+" 帧 · "+key);
}
function saved(paint:()=>void) {
    ctx.save();
    try {paint()} finally {ctx.restore()}
}

// Immutable instance records are shared by successive display lists. Seeking
// restores placement directly without firing skipped actions or sound cues.
function indexFrames(timeline:Frame[]) {
    const depths = new Map<number,Instance>();
    return timeline.map(([edits]) => {
        for (const item of edits) {
            if (item.length === 1) depths.delete(item[0]);
            else depths.set(item[0], item);
        }
        return [...depths.values()].sort((a,b) => a[0]-b[0]);
    });
}
// @include actions.ts
// @include timeline.ts
// @include bitmap.ts
// @include text.ts
// @include avm2.ts
const vm=movie.avm2?createAVM2(movie.avm2):undefined;

const unit:Tint = [256,256,256,256,0,0,0,0];
function compose(parent:Tint, local:Tint|null):Tint {
    if (!local) return parent;
    if (parent === unit) return local;
    return local.map((v,i) => i<4 ? v*parent[i]/256 : v*parent[i-4]/256+parent[i]) as Tint;
}
function color(c:RGBA, tint:Tint, target?:RGBA, t=0) {
    const component = (i:number) => {
        const raw = target ? c[i]+(target[i]-c[i])*t : c[i];
        return Math.max(0,Math.min(255,raw*tint[i]/256+tint[i+4]));
    };
    return 'rgba('+component(0)+','+component(1)+','+component(2)+','+component(3)/255+')';
}

const paths = new WeakMap<Drawing,Map<number,Path2D>>();
function geometry(draw:Drawing, ratio:number) {
    let cache = paths.get(draw);
    if (!cache) paths.set(draw,cache=new Map());
    if (!draw.target) ratio=0;
    const old = cache.get(ratio);
    if (old) return old;
    const path = new Path2D();
    const src = draw.path, dest = draw.target?.path;
    let i=0;
    function read() {
        const j=i++;
        return dest ? src[j]+(dest[j]-src[j])*ratio/65535 : src[j];
    }
    while (i<src.length) {
        switch (src[i++]) {
            case 0: path.moveTo(read(),read()); break;
            case 1: path.lineTo(read(),read()); break;
            case 2: path.quadraticCurveTo(read(),read(),read(),read()); break;
            case 3: path.closePath(); break;
            case 4: path.bezierCurveTo(read(),read(),read(),read(),read(),read()); break;
            default: throw new Error("Invalid path");
        }
    }
    if (cache.size >= 64) cache.clear();
    cache.set(ratio,path);
    return path;
}

function paintShape(id:number, tint:Tint, ratio:number) {
    for (const d of movie.shapes[id]) {
        try {saved(()=>paintPart(d,tint,ratio))}
        catch(e) {fault("图形 "+id,e)}
    }
}
function paintPart(d:Drawing,tint:Tint,ratio:number) {
    const t = ratio/65535;
    let path = geometry(d,ratio);
    let ink:string|CanvasGradient|CanvasPattern;
    const p = d.paint;
    const target = d.target?.paint;
    if (Array.isArray(p)) {
        ink = color(p,tint,Array.isArray(target)?target:undefined,t);
    } else if ("bitmap" in p) {
        ink=bitmapPaint(p,target,tint,t);
    } else {
        // Draw in gradient space, preserving rotation, skew and unequal radii.
        const dest = target && !Array.isArray(target) && !("bitmap" in target) ? target : p;
        const matrix = new DOMMatrix(p.matrix.map((v,i) => v+(dest.matrix[i]-v)*t));
        if(!p.stops.length) return;
        if(matrix.a*matrix.d===matrix.b*matrix.c) {
            ink=color(p.stops[0][1],tint,dest.stops[0]?.[1],t);
        } else {
            const outline = new Path2D();
            outline.addPath(path,matrix.inverse());
            ctx.transform(matrix.a,matrix.b,matrix.c,matrix.d,matrix.e,matrix.f);
            path = outline;
            const r = 16384;
            const gradient = p.radial ? ctx.createRadialGradient(r*p.focus,0,0,0,0,r) :
                ctx.createLinearGradient(-r,0,r,0);
            p.stops.forEach(([x,c],i) => {
                const [end,rgba] = dest.stops[i] || [x,c];
                gradient.addColorStop((x+(end-x)*t)/255,color(c,tint,rgba,t));
            });
            ink = gradient;
        }
    }
    if (d.width === null) {
        ctx.fillStyle=ink;
        ctx.fill(path,"evenodd");
    } else {
        const m=ctx.getTransform();
        const scale=Math.sqrt(Math.abs(m.a*m.d-m.b*m.c));
        ctx.lineWidth = Math.max(1/(scale||1),d.width+((d.target?.width??d.width)-d.width)*t);
        ctx.lineCap="round";
        ctx.lineJoin="round";
        ctx.strokeStyle=ink;
        ctx.stroke(path);
    }
}

// Hit-test paths are in backing-store coordinates, including ancestor transforms.
function outline(id:number,ratio:number,matrix:DOMMatrix,clip?:Clip,level=0):Path2D {
    const path=new Path2D();
    if (level>=32 || ++work>maxDraws) return path;
    const child=movie.clips[id];
    if (child) {
        const list=clip ? clip.lists[clip.frame] : (layouts.get(id)??indexFrames(child))[0];
        for (const [z,part,m,,r,mask,born] of list) {
            if(work>maxDraws) break;
            if (mask>z) continue;
            const nested=clip?.children.get(slot(z,part,born));
            path.addPath(outline(part,r,matrix.multiply(new DOMMatrix(m)),nested,level+1));
        }
    } else if (movie.text?.[id]) {
        for (const run of staticPaths(id)) path.addPath(run.path,matrix);
    } else if (images.has(id) || movie.fields?.[id]) {
        const img=images.get(id), rect=new Path2D();
        if(img) rect.rect(0,0,img.width*20,img.height*20);
        else rect.rect(...movie.fields![id].bounds);
        path.addPath(rect,matrix);
    } else {
        for (const d of movie.shapes[id] || []) {
            if (d.width===null) path.addPath(geometry(d,ratio),matrix);
        }
    }
    return path;
}

type Hot = {key:string,id:number,owner:Clip,order:number,hit:Path2D[],masks:Path2D[]};
let buttons:Hot[] = [];
let hover:Hot|undefined;
let pressed:Hot|undefined;
let drawOrder=0;
function drawSymbol(owner:Clip,key:string,id:number,tint:Tint,ratio:number,masks:Path2D[],level:number) {
    if (level>=32 || ++work>maxDraws) {
        fault("显示对象 "+id,"绘制层级或数量超限");
        return;
    }
    const child=owner.children.get(key);
    const btn=movie.buttons[id];
    const name=owner.name+"/"+key;
    if (child) drawList(child,tint,masks,level+1);
    else if (btn) {
        const state=stateFor(name), hit:Path2D[]=[];
        btn.parts.forEach(([z,part,mat,colorTx,flags],i)=>{
            if(work>maxDraws)return;
            try {
                saved(()=>{
                    ctx.transform(...mat);
                    if (flags&8) hit.push(outline(part,0,ctx.getTransform(),owner.children.get(key+"@"+i)));
                    if (flags&state) drawSymbol(owner,key+"@"+i,part,compose(tint,colorTx),0,masks,level+1);
                });
            } catch(e) {fault("按钮 "+id+" 部件 "+part,e)}
        });
        buttons.push({key:name,id,owner,order:++drawOrder,hit,masks});
        vm?.button(name,hit,masks);
    } else if (movie.text?.[id]) {
        for (const run of staticPaths(id)) {
            ctx.fillStyle=color(run.ink,tint);
            ctx.fill(run.path,"evenodd");
        }
    } else if (movie.fields?.[id]) paintField(owner,name,movie.fields[id],tint,masks);
    else if (images.has(id)) {
        const img=bitmap(id,tint);
        ctx.drawImage(img,0,0,img.width*20,img.height*20);
    } else if (movie.shapes[id]) paintShape(id,tint,ratio);
    else if(!movie.clips[id]) fault("显示对象 "+id,"资源未定义或未解码");
}
function drawList(owner:Clip,tint:Tint,parentMasks:Path2D[],level=0) {
    try {vm?.layer(owner,parentMasks,false)} catch(e) {fault("AS3 图层 "+owner.id,e)}
    let masks:{end:number,path:Path2D}[]=[];
    for (const [z,id,m,cx,ratio,end,born] of owner.lists[owner.frame]) {
        if(work>maxDraws) break;
        masks=masks.filter(mask=>z<=mask.end);
        const key=slot(z,id,born);
        if (end>z) {
            let path=new Path2D();
            try {
                const matrix=ctx.getTransform().multiply(new DOMMatrix(m));
                path=outline(id,ratio,matrix,owner.children.get(key));
            } catch(e) {fault("遮罩 "+id,e)}
            masks.push({end,path});
            continue;
        }
        try {saved(()=>{
            if (masks.length) {
                const base=ctx.getTransform();
                ctx.resetTransform();
                for (const mask of masks) ctx.clip(mask.path,"nonzero");
                ctx.setTransform(base);
            }
            const applied=masks.length ? parentMasks.concat(masks.map(m=>m.path)) : parentMasks;
            if(!vm)ctx.transform(...m);
            else if(!vm.place(owner,key,m,ratio,applied)) return;
            drawSymbol(owner,key,id,compose(tint,cx),ratio,applied,level);
        })} catch(e) {fault("显示对象 "+id,e)}
    }
    try {vm?.layer(owner,parentMasks,true)} catch(e) {fault("AS3 子图层 "+owner.id,e)}
}

const maxDraws=100000;
let work=0, renderFailures=0;
function draw() {
    if(!started) return;
    try {renderFrame();renderFailures=0}
    catch(e) {
        fault("整帧绘制失败",e);
        buttons=[];fields=[];vm?.begin();
        if (++renderFailures===3) suspendPlayback("画面连续绘制失败");
    }
}
function renderFrame() {
    work=drawOrder=0;
    vm?.begin();
    fields=[];
    buttons=[];
    ctx.resetTransform();
    ctx.fillStyle=color(movie.background,unit);
    ctx.fillRect(0,0,canvas.width,canvas.height);
    saved(()=>{
        ctx.scale(canvas.width/movie.width/20,canvas.height/movie.height/20);
        ctx.translate(-movie.origin[0],-movie.origin[1]);
        drawList(root,unit,[]);
    });
    screen.drawImage(surface,0,0);
    if (hover && !buttons.some(b=>b.key===hover?.key)) {
        hover=undefined;
        canvas.style.cursor="default";
    }
    canvas.dataset.frame=String(root.frame+1);
    if (editor && !fields.some(b=>b.key===editor?.box.key && b.owner===editor.box.owner)) editor.node.blur();
}
function resize() {
    const scale = Math.min(innerWidth/movie.width,innerHeight/movie.height);
    const dpi = Math.min(devicePixelRatio||1, 3, 4096/(movie.width*scale), 4096/(movie.height*scale));
    canvas.style.width = movie.width*scale+"px";
    canvas.style.height = movie.height*scale+"px";
    canvas.width = Math.max(1,Math.round(movie.width*scale*dpi));
    canvas.height = Math.max(1,Math.round(movie.height*scale*dpi));
    surface.width=canvas.width;
    surface.height=canvas.height;
    draw();
}

// Decode before starting an audible opening. Some browsers initially suspend
// Web Audio even for local files, so the visual clock must wait as well.
function openAudio() {
    try {
        const audio=new AudioContext();
        // Several original cues can overlap at full volume. Leave ordinary samples
        // untouched and round only peaks above 0.8 instead of clipping at the device.
        const mix = audio.createGain();
        mix.gain.value=0.25;
        const peakGuard=audio.createWaveShaper();
        peakGuard.curve=Float32Array.from({length:8193},(_,i)=>{
            const x=(i-4096)/1024;
            return Math.abs(x)<=0.8 ? x : Math.sign(x)*(0.8+0.2*Math.tanh((Math.abs(x)-0.8)/0.2));
        });
        mix.connect(peakGuard).connect(audio.destination);
        return {audio,mix};
    } catch(e) {
        fault("音频设备不可用",e);
        return {};
    }
}
const {audio,mix}=openAudio();
const buffers = new Map<number,AudioBuffer>();
let ready=false;
const effects = new Map<AudioBufferSourceNode,number>();

const period=1/movie.fps;
let audioClock=false, next=0;
// The two clocks have different origins. Carry the remaining part of the
// current frame across the switch, even if statechange arrives after resume.
function clock() {
    const running=audio?.state==="running";
    const now=running ? audio.currentTime : performance.now()/1000;
    if (running!==audioClock) {
        next+=now-(audioClock ? audio!.currentTime : performance.now()/1000);
        audioClock=running;
    }
    return now;
}

async function decode(id:number, item:Stream|Sound) {
    if(!audio) return;
    try {
        const bytes=Uint8Array.from(atob(item.mp3), c=>c.charCodeAt(0));
        const buffer=await audio.decodeAudioData(bytes.buffer);
        buffers.set(id,buffer);
    } catch(e) {fault(id<0?"音轨 "+(-1-id):"音效 "+id,e)}
}
const decoded=Promise.all([
    ...Object.entries(movie.sounds).map(([id,item])=>decode(+id,item)),
    ...(movie.track ? [decode(-1,movie.track)] : []),
    ...Object.entries(movie.streams || {}).map(([id,track])=>decode(-1-Number(id),track))
]).then(()=>{
    ready=true;
    canvas.dataset.audio=String(buffers.size);
    if(started) syncTree(root);
});

function stopStream(c:Clip) {
    try {c.source?.stop()} catch(e) {fault("停止音轨 "+c.id,e)}
    c.source=undefined;
    c.active=-1;
}
function silence() {
    stopTree(root);
    for (const [source,id] of effects) {
        try {source.stop()} catch(e) {fault("停止音效 "+id,e)}
    }
    effects.clear();
}
function windowAt(c:Clip,index=c.frame) {
    return c.track?.windows.findIndex(([from,to])=>from<=index && index<to) ?? -1;
}
function syncTree(c:Clip) {
    if (playPrompt || suspended) return;
    if (c.track) {
        try {syncStream(c,c.track)}
        catch(e) {
            fault("流式音轨 "+c.id,e);
            stopStream(c);
            c.muted=windowAt(c);
        }
    }
    for(const child of c.children.values()) syncTree(child);
}
function syncStream(c:Clip,track:Stream) {
    const buffer=buffers.get(-1-c.id);
    if (!buffer || !audio || !mix || audio.state!=="running") return;
    const index=c.playing ? windowAt(c) : -1;
    if (index===c.active && !c.dirty) return;
    stopStream(c);
    c.dirty=false;
    if (index<0 || index===c.muted) return;
    c.active=index;
    const [,end,limit]=track.windows[index];
    const sample=track.offsets[c.frame];
    if (sample==null) {c.active=-1;return}
    const now=clock();
    const at=next-period;
    const offset=sample/track.rate+now-at;
    // A known StopSounds following a straight-line opening can be scheduled
    // on the audio thread. A late animation callback must not spill into PLAY.
    const until=c===root && opening?.stop && c.frame<opening.exit-1
        ? Math.min(end,opening.exit-1) : end;
    const remaining=(until-c.frame)*period+at-now;
    const pcmEnd=Math.min(buffer.duration,limit/track.rate);
    const duration=Math.min(remaining+Math.min(0,offset),pcmEnd-Math.max(offset,0));
    if (duration<=0) return;
    const source=audio.createBufferSource();
    source.buffer=buffer;
    source.connect(mix);
    source.start(now-Math.min(0,offset),Math.max(offset,0),duration);
    // Only a successfully started source may be stopped during recovery.
    c.source=source;
}

function cue(event:Cue, late=0) {
    try {playEffect(event,late)}
    catch(e) {fault("音效 "+event.id,e)}
}
function playEffect(event:Cue,late:number) {
    if(suspended || !audio || !mix) return;
    const id=event.id;
    for (const [src,sound] of effects) if (sound===id) {
        if (event.kind===1) return;
        if (event.kind===2) {src.stop();effects.delete(src)}
    }
    const buffer=buffers.get(id), item=movie.sounds[id];
    if (event.kind===2 || !buffer || !item) return;
    // Don't queue missed effects for the first gesture when the movie starts silently.
    if (!startControl && audio.state!=="running" && !unlocking) return;
    const begin=event.start/44100;
    const finish=Math.min(item.count/item.rate,event.end===null ? Infinity : event.end/44100);
    const length=finish-begin;
    const remaining=event.loops*length-late;
    if (remaining<=0 || length<=0) return;
    const src=audio.createBufferSource();
    src.buffer=buffer;
    const offset=item.seek/item.rate+begin;
    if (offset>=buffer.duration || offset+length<=0) {
        fault("音效 "+id,"播放区间超出解码范围");
        return;
    }
    if (event.loops>1) {
        src.loop=true;
        src.loopStart=Math.max(0,offset);
        src.loopEnd=offset+length;
    }
    const now=audio.currentTime;
    if (event.env.length) {
        // Use separate gains to preserve stereo envelopes on mono source audio.
        const merger=audio.createChannelMerger(2);
        const split=audio.createChannelSplitter(buffer.numberOfChannels);
        src.connect(split);
        for (let side=0;side<2;side++) {
            const node=audio.createGain();
            split.connect(node,Math.min(side,buffer.numberOfChannels-1));
            node.connect(merger,0,side);
            node.gain.setValueAtTime(event.env[0][side+1],now);
            for (const e of event.env) {
                node.gain.linearRampToValueAtTime(e[side+1],now+Math.max(0,e[0]/44100-late));
            }
        }
        merger.connect(mix);
    } else src.connect(mix);
    src.onended=()=>effects.delete(src);
    src.start(now,Math.max(0,offset+(late%length)),remaining);
    effects.set(src,id);
}

let playPrompt:HTMLDivElement|undefined;
function hasOpeningStream(c:Clip):boolean {
    const limit=c===root && opening ? opening.exit-1 : c.frame+1;
    if (c.playing && buffers.has(-1-c.id) && c.track?.windows.some(([from,to],i)=>
        from<limit && to>c.frame && i!==c.muted)) return true;
    for (const child of c.children.values()) if (hasOpeningStream(child)) return true;
    return false;
}
function beginPlayback() {
    playPrompt?.remove();
    playPrompt=undefined;
    // Time spent decoding or waiting for a gesture is not movie time.
    next=clock()+period;
    syncTree(root);
    schedule();
}
function waitForPlayback(template:HTMLTemplateElement) {
    const panel=playPrompt=template.content.querySelector("div")!;
    panel.onclick=()=>{
        unlock();
        unlocking?.then(()=>{
            if (playPrompt && audio?.state!=="running") message("声音播放受限，请再次点击画面");
        });
    };
    document.body.append(template.content);
    template.remove();
    panel.querySelector("button")!.focus({preventScroll:true});
}
let unlocking:Promise<void>|undefined;
function unlock() {
    if (!audio || audio.state==="running" || unlocking) return;
    // A blocked device must not leave an interactive button waiting forever.
    unlocking=Promise.race([audio.resume(),new Promise<void>(done=>setTimeout(done,250))])
        .catch(()=>message("声音播放受限，请再次点击画面"))
        .finally(()=>{unlocking=undefined});
}
if(audio) audio.onstatechange=()=>{
    clock();
    if (playPrompt && audioClock) {
        beginPlayback();
        canvas.focus({preventScroll:true});
        return;
    }
    if (started) {
        if (audioClock) syncTree(root);
        else stopTree(root);
    }
    schedule();
};
function eventOf(btn:Hot|undefined, flag:number) {
    if (!btn) return;
    const def=movie.buttons[btn.id];
    const sound=def.audio?.[flag];
    if (sound) cue(sound);
    for (const [flags,actions] of def.events) if (flags&flag) {
        const now=clock();
        if (!live(root) || btn.owner===root) next=now+period;
        run(btn.owner,actions,now);
        reconcile(root,now,false);
        draw();
        syncTree(root);
        schedule();
    }
}
function hit(e:PointerEvent):Hot|Box|undefined {
    const rect=canvas.getBoundingClientRect();
    const x=(e.clientX-rect.left)*canvas.width/rect.width;
    const y=(e.clientY-rect.top)*canvas.height/rect.height;
    const field=fields.findLast(f=>ctx.isPointInPath(f.hit,x,y) && f.masks.every(mask=>ctx.isPointInPath(mask,x,y)));
    for (let i=buttons.length-1;i>=0;i--) {
        const b=buttons[i];
        if(field && field.order>b.order) return field;
        if (b.masks.every(mask=>ctx.isPointInPath(mask,x,y)) &&
            b.hit.some(path=>ctx.isPointInPath(path,x,y,"evenodd"))) return b;
    }
    return field;
}
function over(item?:Hot|Box) {
    const current=item && "id" in item ? item : undefined;
    canvas.style.cursor=current?"pointer":item?"text":"default";
    if (hover?.key===current?.key) return;
    const old=hover;
    hover=current;
    eventOf(old,2);
    eventOf(current,1);
    reconcile(root,clock(),false);
    draw();
    schedule();
}
canvas.onpointermove=e=>{over(hit(e));vm?.pointer("mouseMove",e)};
canvas.onpointerleave=e=>{over();vm?.pointer("leave",e)};
canvas.onpointerdown=e=>{
    if (e.button!==0 || !e.isPrimary) return;
    unlock();
    vm?.pointer("mouseDown",e);
    const target=hit(e);
    if (target && "field" in target) {
        e.preventDefault();
        focusField(target);
        return;
    }
    canvas.setPointerCapture(e.pointerId);
    over(target);
    pressed=hover;
    eventOf(pressed,4);
    reconcile(root,clock(),false);
    draw();
    schedule();
};
canvas.onpointercancel=e=>{pressed=undefined;over();vm?.pointer("cancel",e);draw()};
canvas.onpointerup=async e=>{
    if (e.button!==0 || !e.isPrimary) return;
    const target=hit(e);
    const release=target && "id" in target && pressed?.key===target.key;
    pressed=undefined;
    if (!ready) await decoded;
    if (release && unlocking && audio?.state!=="running") await unlocking;
    vm?.pointer("mouseUp",e);
    if (release) eventOf(target,8);
    if (e.pointerType!=="mouse") over();
    reconcile(root,clock(),false);
    draw();
};
canvas.onkeydown=async e=>{
    if(vm)return;
    if (e.repeat || !["Enter"," "].includes(e.key)) return;
    e.preventDefault();
    unlock();
    if (!ready) await decoded;
    if (unlocking && audio?.state!=="running") await unlocking;
    const b=buttons.find(b=>movie.buttons[b.id].events.some(([flags,ops])=>
        (flags&8) && ops.some(op=>typeof op==="object" && "frame" in op)));
    if (b) eventOf(b,8);
};
if(vm) {
    window.addEventListener("keydown",e=>{
        if(playPrompt)return;
        if(!editor && [" ","ArrowLeft","ArrowRight","ArrowUp","ArrowDown"].includes(e.key)) e.preventDefault();
        unlock();vm.keyboard("keyDown",e);
    });
    window.addEventListener("keyup",e=>{if(!playPrompt)vm.keyboard("keyUp",e)});
}
function start() {
    started=true;
    const at=clock();
    run(root,[],at,true);
    reconcile(root,at,false);
    resize();
    if (!suspended && startControl && audio && audio.state!=="running" && (hasOpeningStream(root) || effects.size)) waitForPlayback(startControl);
    else beginPlayback();
    addEventListener("resize",resize);
    for(const warning of (chinese ? movie.warnings : movie.warningsEn)||[]) console.warn(warning);
}
if (movie.images || movie.track || movie.streams || movie.timeline[0][1].length) {
    Promise.all([loadImages(),decoded]).then(start).catch(e=>{console.error(e);message("无法载入动画资源")});
} else start();
