// Compare the same, unmodified, offline export under two clocks. A controlled
// atlas identifies the graphics. A native-speed pass observes actual presentation.
const fs=require("node:fs"),path=require("node:path"),assert=require("node:assert/strict");
const {pathToFileURL}=require("node:url");
const {chromium}=require("playwright");
const {clock}=require("../browser/rendering.cjs");
const cases=require("../fixtures/cases.json");
const work=path.resolve(__dirname,"../../.build/adobe");

function monitor(){
    const Native=AudioContext;
    window.log4={peaks:[],frames:[],starts:[],preClick:[],states:[],intro:[],audioFrames:[]};
    let ac;
    const watch=new MutationObserver(records=>{
        if(!ac || !records.length)return;
        const n=+records.at(-1).target.dataset.frame, now=performance.now();
        const dest=window.epoch4?log4.audioFrames:log4.intro;
        if(dest.at(-1)?.[0]!==n)dest.push([n,now,ac.currentTime,ac.state]);
    });
    watch.observe(document,{subtree:true,attributes:true,attributeFilter:["data-frame"]});
    window.AudioContext=class extends Native {
        constructor(){
            super();ac=this;window.testAudio=this;
            const analyser=this.createAnalyser(),dest=this.destination;
            const connect=AudioNode.prototype.connect;
            analyser.fftSize=1024;
            analyser.connect(dest);
            AudioNode.prototype.connect=function(out,...args){
                return connect.call(this,out===dest?analyser:out,...args);
            };
            const arr=new Float32Array(analyser.fftSize);
            setInterval(()=>{
                if(!window.epoch4)return;
                analyser.getFloatTimeDomainData(arr);
                let peak=0;
                for(let x of arr)peak=Math.max(peak,Math.abs(x));
                log4.peaks.push([Math.round(performance.now()-epoch4),+peak.toFixed(6)]);
            },10);
            log4.rate=this.sampleRate;
            this.addEventListener("statechange",()=>log4.states.push([this.state,this.currentTime]));
        }
        createBufferSource(){
            const s=super.createBufferSource(),start=s.start.bind(s),stop=s.stop.bind(s);
            let event;
            s.start=(...args)=>{
                event={frame:+document.querySelector("canvas").dataset.frame,
                    at:window.epoch4?Math.round(performance.now()-epoch4):null,duration:s.buffer.duration,args};
                (window.epoch4?log4.starts:log4.preClick).push(event);
                start(...args);
            };
            s.stop=(when=0)=>{
                if(event)event.stop=Math.max(this.currentTime,when);
                stop(when);
            };
            return s;
        }
    };
    document.addEventListener("pointerup",()=>{
        if(window.epoch4)return;
        window.epoch4=performance.now();
        log4.release=[ac.currentTime,ac.state];
        let before;
        const observe=()=>{
            const n=+document.querySelector("canvas").dataset.frame;
            if(n!==before)log4.frames.push([Math.round(performance.now()-epoch4),n]);
            before=n;requestAnimationFrame(observe);
        };
        requestAnimationFrame(observe);
    },true);
}
async function run(browser,s,real){
    const {id,width,height,fps,menu,start,first,last,replay,replayed}=s;
    const out=path.join(work,"browser",id);
    fs.mkdirSync(out,{recursive:true});
    const file=pathToFileURL(path.join(work,"offline",path.parse(s.file).name+".html")).href;
    const p=await browser.newPage({offline:true,viewport:{width,height},deviceScaleFactor:1.75});
    const errors=[],requests=[];
    p.on("pageerror",e=>errors.push(e.message));p.on("request",r=>requests.push(r.url()));
    p.on("popup",()=>errors.push("popup"));
    await p.addInitScript(real?monitor:clock);
    await p.goto(file);
    const frame=()=>p.evaluate(()=>+document.querySelector("canvas").dataset.frame);
    const click=async pos=>{await p.mouse.click(...pos);await p.mouse.move(8,7);await p.waitForTimeout(50)};
    const save=async label=>{
        const [n,url]=await p.evaluate(()=>{const c=document.querySelector("canvas");return [+c.dataset.frame,c.toDataURL()]});
        fs.writeFileSync(path.join(out,label+".png"),Buffer.from(url.split(",")[1],"base64"));
        return n;
    };
    const step=n=>p.evaluate(([n,fps])=>advanceFrames(n,fps),[n,fps]);
    await p.waitForFunction(n=>+document.querySelector("canvas").dataset.audio===n,s.buffers,{polling:40,timeout:10000});
    if(real){
        assert.equal(await p.locator("#play-prompt").count(),0);
        assert.deepEqual(await p.evaluate(()=>log4.preClick.filter(x=>x.duration>15).map(x=>x.frame)),[1]);
        await p.waitForFunction(n=>+document.querySelector("canvas").dataset.frame===n,menu,{polling:25,timeout:18000});
        assert.equal(await p.locator("#enable-sound").count(),0);
        await click(start);
        await p.waitForFunction(n=>+document.querySelector("canvas").dataset.frame===n,last,{polling:50,timeout:70000});
        await p.waitForTimeout(650);
        assert.equal(await save("real-last"),last);
        const log=await p.evaluate(()=>log4);
        log.frames=log.frames.filter(([,n])=>n>=first);
        log.version=browser.version();
        fs.writeFileSync(path.join(out,"real.json"),JSON.stringify(log));
        assert.ok(log.frames.length>1 && log.peaks.some(p=>p[1]>.01));
        console.log(id,"real-time",log.frames.length,"displayed frames",log.starts.length,"post-click audio starts,",log.preClick.length,"before");
    }else{
        const initial=await frame();
        for(let i=1;i<=s.exit-2;i++){
            if(i>1)await step(1);
            assert.equal(await save("intro-"+i),i);
        }
        // The loop-back and first-frame actions execute in the same tick.
        await step(1);
        assert.equal(await frame(),s.exit);
        await step(menu-s.exit);
        assert.equal(await save("idle"),menu);
        await p.mouse.move(...start);await p.mouse.down();await p.mouse.move(18,16);await p.mouse.up();
        await step(4);
        assert.equal(await save("cancel"),menu);
        await click(start);
        await p.waitForFunction(n=>+document.querySelector("canvas").dataset.frame===n,first,{polling:10,timeout:1000});
        for(let i=first;i<=last;i++){
            if(i>first)await step(1);
            assert.equal(await save(i),i);
        }
        await step(6);
        assert.equal(await save("last"),last);
        await click(replay);
        assert.equal(await save("replay"),replayed);
        if(id==="meal"){await step(5);assert.equal(await frame(),menu)}
        else{await step(5);assert.equal(await frame(),replayed+5)}
        fs.writeFileSync(path.join(out,"atlas.json"),JSON.stringify({initial,menu,first,last,replayed,version:browser.version()}));
        console.log(id,last-first+1,"frames and interactions");
    }
    assert.deepEqual(errors,[]);assert.deepEqual(requests,[file]);
    await p.close();
}
module.exports={monitor};
if(require.main===module)(async()=>{
    const complete=path.join(work,"capture-status.json");
    const status={completed:false,started:Date.now()};
    fs.writeFileSync(complete,JSON.stringify(status));
    // The companion opening.cjs run exercises the gesture-required policy.
    const browser=await chromium.launch({channel:process.env.BROWSER_CHANNEL||"msedge",headless:true,
        args:["--autoplay-policy=no-user-gesture-required"]});
    try{
        for(const real of [false,true])await Promise.all(cases.map(s=>run(browser,s,real)));
    }finally{await browser.close()}
    status.completed=true;
    status.build=JSON.parse(fs.readFileSync(path.join(work,"build.json"),"utf8"));
    status.finished=Date.now();
    fs.writeFileSync(complete,JSON.stringify(status));
})().catch(e=>{console.error(e);process.exitCode=1});
