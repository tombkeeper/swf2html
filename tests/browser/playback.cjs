// Run with Playwright + Edge. No server, browser extension or locally hosted
// dependencies are available to the exported movies during these tests.
const fs=require("node:fs");
const path=require("node:path");
const {pathToFileURL}=require("node:url");
const assert=require("node:assert/strict");
const {chromium}=require("playwright");
const real=process.argv.includes("--realtime");
const output=path.resolve(".build/images");
fs.mkdirSync(output,{recursive:true});
const specs=require("../fixtures/cases.json");

function instrumentation(realtime) {
    let now=0, callbacks=[];
    if (!realtime) {
        window.requestAnimationFrame=cb=>callbacks.push(cb);
        performance.now=()=>now*1000;
        window.step=dt=>{
            now+=dt;
            const batch=callbacks;
            callbacks=[];
            for(const f of batch) f(now*1000);
        };
    }
    const Native=window.AudioContext;
    window.peaks=[];
    window.starts=[];
    window.AudioContext=class extends Native {
        constructor() {
            super();
            window.ac=this;
            if (!realtime) Object.defineProperty(this,"currentTime",{get:()=>now});
            else {
                const analyser=this.createAnalyser();
                analyser.connect(this.destination);
                const connect=AudioNode.prototype.connect;
                const target=this.destination;
                AudioNode.prototype.connect=function(to,...args) {
                    return connect.call(this,to===target?analyser:to,...args);
                };
                const data=new Float32Array(analyser.fftSize);
                setInterval(()=>{
                    analyser.getFloatTimeDomainData(data);
                    const max=data.reduce((a,b)=>Math.max(a,Math.abs(b)),0);
                    peaks.push([+document.querySelector("canvas").dataset.frame,max,this.currentTime]);
                },40);
            }
        }
        createBufferSource() {
            const source=super.createBufferSource();
            const start=source.start.bind(source);
            const stop=source.stop.bind(source);
            source.start=(...args)=>{
                const event={start:args,duration:source.buffer.duration,frame:+document.querySelector("canvas").dataset.frame};
                starts.push(event);
                source.stop=(...args)=>{event.stopped=true;stop(...args)};
                source.onended=((fn)=>()=>{event.ended=true;fn?.()})(source.onended);
                start(...args);
            };
            return source;
        }
    };
}

const {readScene}=require("./scene.cjs");
async function check(browser,spec) {
    const {width,height,id,file:source,menu,last,start,replay,first,replayed,buffers,shots}=spec;
    const name=path.parse(source).name;
    const dir=fs.mkdtempSync(path.resolve(".build","single-"));
    const file=path.join(dir,name+".html");
    fs.copyFileSync(path.join(process.env.MOVIES || "examples/real",name+".html"),file);
    const page=await browser.newPage({viewport:{width,height},offline:true});
    const errors=[];
    const requests=[];
    page.on("pageerror",err=>{errors.push(err.message);console.error(err)});
    page.on("request",req=>requests.push(req.url()));
    page.on("popup",()=>errors.push("Unexpected external navigation"));
    await page.addInitScript(instrumentation,real);
    await page.goto(pathToFileURL(file).href);
    const frame=()=>page.evaluate(()=>+document.querySelector("canvas").dataset.frame);
    const shot=async n=>{
        const data=await page.evaluate(()=>document.querySelector("canvas").toDataURL());
        fs.writeFileSync(path.join(output,id+"-html-"+n+".png"),Buffer.from(data.split(",")[1],"base64"));
    };
    const step=async n=>page.evaluate(({n,fps})=>{for(let i=0;i<n;i++)step(1/fps)},{n,fps});
    const click=async pos=>{await page.mouse.click(...pos);await page.mouse.move(1,1)};
    await page.waitForFunction(n=>+document.querySelector("canvas").dataset.audio===n,buffers,{polling:50,timeout:8000});
    const {fps,track}=readScene(file);
    if(!real){
        // Settle a little inside each frame instead of on a floating-point boundary.
        await page.evaluate(ms=>step(ms),0.013);
        assert.equal(await frame(),1);
        await step(spec.exit-2);
        await step(3);
        assert.equal(await frame(),menu);
        await shot(menu);
        await click([10,10]);
        await step(4);
        assert.equal(await frame(),menu);
        await page.mouse.move(...start);
        await page.mouse.down();
        await page.mouse.move(0,0);
        await page.mouse.up();
        assert.equal(await frame(),menu,"release outside must cancel the action");
    } else await page.waitForFunction(n=>+document.querySelector("canvas").dataset.frame===n,menu,{timeout:18000});
    await click(start);
    await page.waitForFunction(()=>ac.state==="running",undefined,{polling:30,timeout:4000});
    if(real) {
        await page.waitForFunction(n=>+document.querySelector("canvas").dataset.frame===n,last,
            {polling:80,timeout:70000});
        await page.waitForTimeout(300);
        const log=await page.evaluate(()=>({peaks,starts}));
        fs.writeFileSync(".build/"+id+"-audio.json",JSON.stringify(log));
        const audible=log.peaks.filter(([,pk])=>pk>0.005);
        const seconds=log.peaks.at(-1)[2]-log.peaks.find(([n])=>n>=first)[2];
        console.log(id,"elapsed",seconds.toFixed(2),"audio sources",log.starts.length,"audible windows",audible.length,"peak",Math.max(...audible.map(a=>a[1])).toFixed(3));
        assert.ok(audible.length>80);
        assert.ok(log.peaks.every(([,peak])=>peak<=1),"clipping at the output");
        assert.ok(Math.abs(seconds-(last-first)/fps)<1.5);
        const streams=log.starts.filter(s=>s.duration>15 && s.frame>=first);
        assert.equal(streams.length,3);
        for (const [i,source] of streams.entries()) {
            const [from,end,maxSamples]=track.windows[i];
            const [,offset,length]=source.start;
            assert.ok(source.frame>=from+1 && source.frame<=end);
            assert.ok(offset+length <= maxSamples/track.rate+0.00001,"stream exceeded its source samples");
            assert.ok(Math.abs(offset-track.offsets[source.frame-1]/track.rate)<0.1,"stream out of sync");
        }
        assert.ok(log.starts.filter(s=>s.duration<=15).length>3);
    } else {
        for(let pass=0;pass<4;pass++) {
            const from=await frame();
            assert.equal(from,pass && id==="onion"?replayed:first);
            const targets=(pass===0 ? shots.filter(n=>n>=from) : [last]);
            for(const target of targets) {
                await page.evaluate(({target,fps})=>{
                    const count=target-(+document.querySelector("canvas").dataset.frame);
                    for(let i=0;i<count;i++)step(1/fps);
                },{target,fps});
                assert.equal(await frame(),target);
                if(pass===0) await shot(target);
            }
            await step(3);
            assert.equal(await frame(),last);
            if(pass===3)break;
            await click(replay);
            assert.equal(await frame(),replayed);
            if(id==="meal") await click(start);
        }
        const stats=await page.evaluate(()=>starts);
        const streams=stats.filter(s=>s.duration>15 && s.frame>=first);
        assert.equal(streams.length,12);
        assert.ok(streams.every(s=>s.stopped || s.ended),"old stream still playing after replay");
        console.log(id,"complete runs",4,"sources",stats.length,"streams",streams.length);
        if(id==="meal") {
            await click([310,54]);
            assert.match(await page.locator("#notice").textContent(),/a-kuei/);
        }
    }
    assert.deepEqual(errors,[]);
    assert.deepEqual(requests,[pathToFileURL(file).href]);
    await page.close();
    fs.unlinkSync(file);
    fs.rmdirSync(dir);
    console.log(id,"PASS");
}
(async()=>{
    const browser=await chromium.launch({channel:process.env.BROWSER_CHANNEL||"msedge",headless:true,
        args:["--autoplay-policy=no-user-gesture-required"]});
    try { await Promise.all(specs.map(spec=>check(browser,spec))) }
    finally {await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
