// Exercises the release HTML unchanged. The fault injection lives only in
// isolated browser pages, not in the converter or its exported runtime.
const assert=require("node:assert/strict");
const fs=require("node:fs"),path=require("node:path");
const {pathToFileURL}=require("node:url");
const {chromium}=require("playwright");
const {clock}=require("./rendering.cjs");
const {sceneJson}=require("./scene.cjs");

async function visit(browser,file,inject,locale) {
    const html=fs.readFileSync(file,"utf8");
    assert.ok(html.startsWith("<!doctype html>\n<!-- swf2html -->"),file);
    const scene=JSON.parse(sceneJson(html));
    const p=await browser.newPage({offline:true,locale,viewport:{width:Math.round(scene.width),height:Math.round(scene.height)}});
    const errors=[],requests=[],warnings=[];
    p.on("console",msg=>{if(msg.type()==="warning")warnings.push(msg.text())});
    p.on("pageerror",e=>errors.push(e.message));
    p.on("request",r=>requests.push(r.url()));
    await p.addInitScript(clock);
    if(inject)await p.addInitScript(inject);
    const url=pathToFileURL(path.resolve(file)).href;
    await p.goto(url);
    await p.waitForFunction(()=>document.querySelector("canvas")?.dataset.frame,undefined,{polling:15,timeout:8000});
    if(await p.locator("#enable-sound").count())await p.mouse.click(5,5);
    p.check=async()=>{
        assert.deepEqual(errors,[],file);
        assert.deepEqual(requests,[url],file);
        await p.close();
    };
    p.step=n=>p.evaluate(([n,fps])=>{
        advanceFrames(n,fps);
        return +document.querySelector("canvas").dataset.frame;
    },[n,scene.fps]);
    p.pixel=(x,y=40)=>p.evaluate(([x,y])=>pixel(x,y).slice(0,3),[x,y]);
    p.faults=()=>p.evaluate(()=>+(document.querySelector("canvas").dataset.faults||0));
    p.scene=scene;
    p.warnings=warnings;
    return p;
}

async function compression(browser) {
    const file=".build/fixtures/tolerance-isolated.html";
    const fallback=await visit(browser,file,()=>{Uint8Array.fromBase64=undefined});
    assert.equal(await fallback.step(2),3);
    await fallback.check();

    for (const [locale,reason,expected] of [
        ["zh-CN","unsupported",/浏览器不支持.*--no-compress/],
        ["en-US","unsupported",/browser cannot decompress.*--no-compress/],
        ["zh-TW","corrupt",/无法解压或读取动画数据/],
        ["ja-JP","corrupt",/Cannot decompress or read/]
    ]) {
        const p=await browser.newPage({offline:true,locale});
        const errors=[];
        p.on("pageerror",e=>errors.push(e.message));
        await p.addInitScript(reason=>{
            if(reason==="unsupported") window.DecompressionStream=undefined;
            else Uint8Array.fromBase64=()=>new Uint8Array([1,2,3]);
        },reason);
        await p.goto(pathToFileURL(path.resolve(file)).href);
        await p.locator("#notice").waitFor({state:"visible",timeout:3000});
        assert.match(await p.locator("#notice").textContent(),expected);
        assert.equal(await p.locator("canvas").getAttribute("data-frame"),null);
        assert.deepEqual(errors,[]);
        await p.close();
    }
    console.log("PASS Base64 fallback and localized Gzip errors");
}

async function tolerance(browser) {
    await compression(browser);
    const fixture=name=>".build/fixtures/tolerance-"+name+".html";
    const green=[24,104,64],red=[255,0,0],bg=[238,241,255];
    const ref=await visit(browser,fixture("reference"),undefined,"zh-CN");
    assert.equal(await ref.step(3),3);
    assert.deepEqual(await ref.pixel(24),red);
    assert.deepEqual(await ref.pixel(200),green);
    assert.ok(ref.warnings.some(w=>w.includes("99 帧越界")));
    await ref.check();
    const bad=await visit(browser,fixture("damaged"),undefined,"zh-HK");
    assert.equal(await bad.locator("html").getAttribute("lang"),"zh-CN");
    const log=bad.warnings.join("\n");
    for(const s of ["位图 1","声音 4","声音 65000","显示对象 62000","空深度","循环引用","AVM1"])
        assert.ok(log.includes(s),s);
    assert.deepEqual(await bad.pixel(24),red);
    assert.deepEqual(await bad.pixel(228,18),[239,151,0]);
    assert.match(log,/渐变矩阵不可逆/);
    assert.equal(await bad.step(1),2);
    assert.deepEqual(await bad.pixel(140),green);
    assert.equal(await bad.step(6),3,"a separate Stop must survive a broken script");
    assert.deepEqual(await bad.pixel(200),green);
    assert.ok(await bad.faults()>0);
    await bad.check();
    const en=await visit(browser,fixture("damaged"),undefined,"ja-JP");
    assert.equal(await en.locator("html").getAttribute("lang"),"en");
    assert.match(en.warnings.join("\n"),/missing bitmap 1/);
    assert.doesNotMatch(en.warnings.join("\n"),/\p{Script=Han}/u);
    assert.deepEqual(await en.pixel(24),red);
    assert.equal(await en.step(6),3);
    assert.deepEqual(await en.pixel(200),green);
    await en.check();
    console.log("PASS invalid jump, bitmap, sound, depth, child cycle, independent actions");

    // Fail a path after changing its transform. The next sibling must render
    // with its original matrix and clip, on the very same frame.
    const file=fixture("isolated");
    const part=await visit(browser,file,()=>{
        const proto=CanvasRenderingContext2D.prototype,native=proto.fill;
        proto.fill=function(...args){
            if(Math.abs(this.getTransform().e-8)<.01){
                this.translate(500,0);
                throw Error("test fill");
            }
            return native.apply(this,args);
        };
    });
    assert.deepEqual(await part.pixel(24),bg);
    assert.deepEqual(await part.pixel(80),green);
    assert.equal(await part.step(2),3);
    assert.equal(await part.faults(),1,"deduplicate repeated faults");
    assert.deepEqual(await part.pixel(200),green);
    await part.check();

    const transient=await visit(browser,file,()=>{
        const proto=CanvasRenderingContext2D.prototype,native=proto.fillRect;
        let calls=0;
        proto.fillRect=function(...args){
            if(++calls===2)throw Error("test transient");
            return native.apply(this,args);
        };
    });
    assert.equal(await transient.step(1),1);
    assert.deepEqual(await transient.pixel(80),green);
    assert.equal(await transient.step(1),3);
    assert.deepEqual(await transient.pixel(200),green);
    await transient.check();

    for (const [locale,notice] of [["zh-Hant-TW",/已暂停/],["en-US",/Playback paused/],["de-DE",/Playback paused/]]) {
        const persistent=await visit(browser,file,undefined,locale);
        await persistent.evaluate(()=>{
            CanvasRenderingContext2D.prototype.fillRect=()=>{throw Error("test persistent")};
            window.dispatchEvent(new Event("resize"));
        });
        await persistent.step(3);
        assert.match(await persistent.locator("#notice").textContent(),notice);
        await persistent.check();
    }
    const silent=await visit(browser,file,()=>{
        window.AudioContext=class {constructor(){throw Error("test no audio device")}};
    });
    assert.equal(await silent.step(2),3);
    assert.deepEqual(await silent.pixel(200),green);
    assert.equal(await silent.faults(),1);
    await silent.check();
    const images=await visit(browser,".build/fixtures/missing-bitmap.html",()=>{
        HTMLImageElement.prototype.decode=async()=>{throw Error("test decode")};
    });
    assert.equal(await images.step(2),3);
    assert.deepEqual(await images.pixel(50,10),red);
    assert.equal(await images.faults(),1);
    await images.check();
    console.log("PASS drawing state, previous frame, repeated failure, absent audio and image decode");
}

// Capture each reachable frame in the configured path, including holds. Use
// the exported frame number, not just pixel changes (a still can be intended).
async function walkthrough(p,s,compare) {
    const digest=async(count,start)=>p.evaluate(async({count,start,fps,compare})=>{
        const canvas=document.querySelector("canvas"),ctx=canvas.getContext("2d",{willReadFrequently:true});
        const out=[];
        for(let i=0;i<count;i++) {
            if(i)advanceFrames(1,fps);
            const n=+canvas.dataset.frame;
            if(n!==start+i)throw Error("Expected frame "+(start+i)+", got "+n);
            if(compare){
                const bytes=ctx.getImageData(0,0,canvas.width,canvas.height).data;
                const hash=await crypto.subtle.digest("SHA-256",bytes);
                out.push(Array.from(new Uint8Array(hash)).join(","));
            }
        }
        return out;
    },{count,start,fps:s.fps,compare});
    async function click(point) {
        await p.mouse.click(...point);
        await p.mouse.move(1,1);
    }
    const frames=await digest(s.exit-2,1);
    assert.equal(await p.step(1),s.exit);
    frames.push(...await digest(s.menu-s.exit+1,s.exit));
    assert.equal(await p.step(5),s.menu);
    await click(s.start);
    assert.equal(await p.step(0),s.first);
    frames.push(...await digest(s.last-s.first+1,s.first));
    assert.equal(await p.step(4),s.last);
    await click(s.replay);
    assert.equal(await p.step(0),s.replayed);
    if(s.replayed===s.menu)await click(s.start);
    const from=await p.step(0);
    assert.equal(await p.step(90),from+90);
    assert.equal(await p.faults(),0);
    assert.equal(await p.evaluate(()=>+document.querySelector("canvas").dataset.audio),s.buffers);
    await p.check();
    return frames;
}

async function audioFailures(browser,file) {
    const p=await visit(browser,file,()=>{
        const context=AudioContext.prototype,decode=context.decodeAudioData;
        let failed=false;
        context.decodeAudioData=function(...args) {
            if(!failed){failed=true;return Promise.reject(Error("test one broken sound"))}
            return decode.apply(this,args);
        };
        const source=AudioBufferSourceNode.prototype,start=source.start;
        window.begun=0;
        source.start=function(...args) {
            if(!window.begun++)throw Error("test one broken stream");
            return start.apply(this,args);
        };
    });
    assert.equal(await p.step(80),80);
    await p.mouse.click(290,175);
    assert.equal(await p.step(100),182);
    assert.equal(await p.evaluate(()=>+document.querySelector("canvas").dataset.audio),8);
    assert.ok(await p.evaluate(()=>window.begun>=3),"later audio did not recover");
    assert.equal(await p.faults(),2);
    await p.check();
    console.log("PASS failed sound decode and stream start, subsequent audio and animation");
}

async function real(browser) {
    const cases=[...require("../fixtures/cases.json"),
        {file:"脚皮.SWF",exit:79,menu:80,first:82,last:1225,fps:10,start:[290,175],replay:[509,319],replayed:83,buffers:9}];
    await audioFailures(browser,path.join(process.env.MOVIES||"examples/real","脚皮.html"));
    const baseline=process.env.BASELINE;
    for(const s of cases){
        const name=path.parse(s.file).name+".html";
        const p=await visit(browser,path.join(process.env.MOVIES||"examples/real",name));
        const current=await walkthrough(p,s,!!baseline);
        if(baseline){
            const old=await visit(browser,path.join(baseline,name));
            const before=await walkthrough(old,s,true);
            assert.equal(current.length,before.length);
            for(let i=0;i<before.length;i++)assert.equal(current[i],before[i],name+" path step "+(i+1));
        }
        console.log("PASS",name,"intro, menu, main, stop, replay, decoded audio",baseline?current.length+" identical frames":"");
    }
}

// For a new trusted export, supply optional one-shot clicks as frame,x,y.
// Report the bounded route instead of guessing which unvisited branch to play.
async function scan(browser,file,steps) {
    const p=await visit(browser,file);
    const clicks=steps.map(spec=>{
        const a=spec.split(",").map(Number);
        assert.ok(a.length===3&&a.every(Number.isFinite),"expected frame,x,y");
        return a;
    });
    const length=p.scene.timeline.length,seen=new Set();
    const limit=Math.min(100000,Math.max(120,length*3));
    let count=0,reason="step limit",last;
    while(count<limit){
        const route=await p.evaluate(({fps,stop,remaining})=>{
            const c=document.querySelector("canvas"),frames=[];
            let current=+c.dataset.frame;
            for(let i=0;i<remaining;i++){
                frames.push(current);
                if(current===stop)return {frames,click:true};
                advanceFrames(1,fps);
                if(+c.dataset.frame===current)return {frames,held:true};
                current=+c.dataset.frame;
            }
            return {frames};
        },{fps:p.scene.fps,stop:clicks[0]?.[0],remaining:Math.min(240,limit-count)});
        for(const n of route.frames)seen.add(n);
        last=route.frames.at(-1);
        count+=route.frames.length;
        if(route.click){const [,x,y]=clicks.shift();await p.mouse.click(x,y);continue}
        if(route.held){reason="root held or waiting for interaction";break}
        if(seen.size===length&&!clicks.length){reason="all root frames visited";break}
    }
    const faults=await p.faults();
    console.log({file,visited:seen.size,length,last,reason,unusedClicks:clicks.length,faults,warnings:p.warnings});
    await p.check();
    assert.equal(clicks.length,0,"not all planned clicks were reached");
    assert.equal(faults,0,"runtime reported faults");
}

(async()=>{
    const b=await chromium.launch({channel:process.env.BROWSER_CHANNEL||"msedge",headless:true,
        args:["--autoplay-policy=no-user-gesture-required"]});
    try {
        const [mode,file,...steps]=process.argv.slice(2);
        if(mode==="--scan")await scan(b,file,steps);
        else if(mode==="--real")await real(b);
        else if(!mode)await tolerance(b);
        else throw Error("Expected --real or --scan <file.html> [frame,x,y ...]");
    } finally {await b.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
