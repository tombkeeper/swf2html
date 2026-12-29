// An immutable display list describes placements, while each live instance
// owns its playhead, child lifetimes, sound source and local variables.
type Clip = {
    id:number, name:string, frame:number, timeline:Frame[], lists:Instance[][],
    children:Map<string,Clip>, vars:Map<string,Scalar>, functions:Map<string,Routine>, playing:boolean,
    track?:Stream|null, source?:AudioBufferSourceNode, muted:number, active:number,
    dirty:boolean, initialized:boolean
};
const layouts=new Map<number,Instance[][]>();
function createClip(id:number,name:string):Clip {
    const timeline=id===0 ? movie.timeline : movie.clips[id];
    let lists=layouts.get(id);
    if (!lists) layouts.set(id,lists=indexFrames(timeline));
    return {id,name,timeline,lists,frame:0,playing:timeline.length>1,initialized:false,
        children:new Map(),vars:new Map(),functions:new Map(),track:id===0?movie.track:movie.streams?.[id],
        muted:-1,active:-1,dirty:true};
}
const root=createClip(0,"");
function stopTree(c:Clip) {
    stopStream(c);
    for (const child of c.children.values()) stopTree(child);
}
function live(c:Clip):boolean {
    if (c===root && vm?.active())return true;
    if (c.playing && c.timeline.length>1) return true;
    for (const child of c.children.values()) if (live(child)) return true;
    return false;
}
function slot(z:number,id:number,born:number) {return z+"."+id+"."+born}
function stateFor(key:string) {
    return hover?.key===key ? (pressed?.key===key ? 4 : 2) : 1;
}

// A placement modification reuses the instance. A remove/replace or a new
// placement at the same depth gets a fresh child, even with the same symbol.
function reconcile(parent:Clip,at:number,step:boolean,depth=0,
                   tree={path:new Set<number>(),count:0}) {
    tree.path.add(parent.id);
    const old=parent.children;
    const children=new Map<string,Clip>();
    function visit(key:string,id:number) {
        if (!movie.clips[id]) return;
        if (tree.path.has(id) || depth>=31 || ++tree.count>8192) {
            fault("子动画 "+id,"循环引用或实例超限");
            return;
        }
        const child=old.get(key) || createClip(id,parent.name+"/"+key);
        children.set(key,child);
        try {
            if (!child.initialized) {
                child.initialized=true;
                run(child,[],at,true);
            } else if (step && child.playing && child.timeline.length>1) advance(child,at);
            reconcile(child,at,step,depth+1,tree);
        } catch(e) {
            fault("子动画 "+id,e);
            stopTree(child);
            children.delete(key);
        } finally {tree.path.delete(id)}
    }
    for (const [z,id,,, , ,born] of parent.lists[parent.frame]) {
        const key=slot(z,id,born);
        visit(key,id);
        const button=movie.buttons[id];
        if (button) {
            const current=stateFor(parent.name+"/"+key);
            button.parts.forEach((part,i)=>{
                if (part[4]&current) visit(key+"@"+i,part[1]);
            });
        }
    }
    for(const [key,child] of old) if(!children.has(key)) stopTree(child);
    parent.children=children;
    if(parent===root)vm?.sync(step);
}

function advance(c:Clip,at:number) {
    c.frame=(c.frame+1)%c.timeline.length;
    if (c.frame===0) {c.dirty=true;c.muted=-1}
    run(c,[],at,true);
}

function run(c:Clip,commands:Action[],at:number,enter=false) {
    for (let budget=0;budget<256;budget++) {
        if (enter) {
            const [,sounds,actions]=c.timeline[c.frame];
            for (const sound of sounds) cue(sound,Math.max(0,clock()-at));
            commands=actions;
        }
        let target:number|undefined;
        function apply(op:Transport) {
            if (op==="play") c.playing=true;
            else if (op==="stop") c.playing=false;
            else if (op==="silence") {silence();c.muted=windowAt(c)}
            else if ("frame" in op) target=op.frame;
            else if ("label" in op) {
                const labels=movie.labels?.[c.id];
                if (labels && Object.hasOwn(labels,op.label)) target=labels[op.label];
                else fault("时间轴 "+c.id,"未知帧标签 "+op.label);
            } else if ("step" in op) {
                target=Math.max(0,Math.min(c.timeline.length-1,c.frame+op.step));
                c.playing=false;
            } else if ("external" in op) message("原作链接未自动打开 · "+op.external);
        }
        for (const cmd of commands) {
            if (typeof cmd==="object" && "program" in cmd) execute(c,cmd.program,apply);
            else apply(cmd);
        }
        if (target===undefined) return;
        if (!Number.isInteger(target)) {
            fault("时间轴 "+c.id,"无效的跳转目标");
            return;
        }
        if (target<0 || target>=c.timeline.length) {
            // Flash Player 32 clamps a numeric GotoFrame to the timeline bounds.
            fault("时间轴 "+c.id,"跳转越界 "+(target+1));
            target=Math.max(0,Math.min(c.timeline.length-1,target));
        }
        if (target===c.frame) return;
        c.dirty=true;
        if (!enter || windowAt(c,target)!==windowAt(c)) c.muted=-1;
        if (!enter && c===root && target<c.frame) silence();
        c.frame=target;
        enter=true;
    }
    c.playing=false;
    fault("时间轴 "+c.id,"已暂停循环跳转");
}

let scheduled=false, started=false, suspended=false, tickFailures=0;
function suspendPlayback(reason:string) {
    suspended=true;
    silence();
    message(reason+"，已暂停播放");
}
function schedule() {
    if (started && !suspended && !playPrompt && !scheduled && live(root)) {scheduled=true;requestAnimationFrame(tick)}
}
function tick() {
    scheduled=false;
    if (suspended) return;
    try {
        stepTimeline();
        tickFailures=0;
    } catch(e) {
        fault("时间轴更新失败",e);
        if (++tickFailures===3) suspendPlayback("时间轴连续更新失败");
    } finally {schedule()}
}
function stepTimeline() {
    const now=clock();
    let changed=false;
    // A stopped parent can have any number of independently running children.
    for (let n=0;live(root) && next<=now+1e-9 && n<120;n++) {
        const at=next;
        next+=period;
        if (root.playing && root.timeline.length>1) advance(root,at);
        reconcile(root,at,true);
        changed=true;
    }
    if (changed) draw();
    syncTree(root);
}
