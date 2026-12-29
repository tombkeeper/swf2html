// Do not lose the start of the soundtrack while waiting for a real gesture.
const assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path");
const {execFileSync}=require("node:child_process");
const {pathToFileURL}=require("node:url");
const {chromium}=require("playwright");
const {monitor}=require("./browser.cjs");
const {readScene}=require("../browser/scene.cjs");
const work=path.resolve(__dirname,"../../.build/adobe");

function exportUrl(s,folder){
    return pathToFileURL(path.join(work,folder,path.parse(s.file).name+".html")).href;
}

async function checkPromptLanguage(browser,s){
    for(const [locale,language,label,notice] of [
        ["zh-CN","zh-CN","播放",/声音播放受限/],
        ["zh-TW","zh-CN","播放",/声音播放受限/],
        ["en-US","en","Play",/Audio is blocked/],
        ["ja-JP","en","Play",/Audio is blocked/]
    ]) {
        const p=await browser.newPage({offline:true,locale,viewport:{width:s.width,height:s.height}});
        await p.addInitScript(()=>{AudioContext.prototype.resume=()=>Promise.reject(Error("test blocked resume"))});
        await p.goto(exportUrl(s,"offline"));
        const button=p.locator("#enable-sound");
        await button.waitFor({state:"visible",timeout:5000});
        assert.equal(await p.locator("html").getAttribute("lang"),language);
        assert.equal(await button.getAttribute("aria-label"),label);
        assert.equal(await button.textContent(),"");
        await button.click();
        await p.locator("#notice").waitFor({state:"visible",timeout:2000});
        assert.match(await p.locator("#notice").textContent(),notice);
        assert.equal(await p.locator("canvas").getAttribute("data-frame"),"1");
        await p.close();
    }
    console.log("PASS same offline page, localized button and blocked audio notice");
}

async function check(browser,s){
    const p=await browser.newPage({offline:true,locale:"zh-CN",viewport:{width:s.width,height:s.height}});
    const errors=[];
    p.on("pageerror",e=>errors.push(e.message));
    await p.addInitScript(monitor);
    await p.goto(exportUrl(s,"offline"));
    const waitFrame=n=>p.waitForFunction(n=>+document.querySelector("canvas").dataset.frame>=n,n,{timeout:16000});
    const btn=p.locator("#enable-sound");
    await btn.waitFor({state:"visible",timeout:5000});
    assert.equal(await p.locator("#play-prompt button").count(),1);
    assert.equal(await btn.textContent(),"");
    assert.equal(await btn.getAttribute("aria-label"),"播放");
    const size=await btn.boundingBox();
    assert.ok(size && size.width===size.height && size.width>=44);
    await p.waitForTimeout(1350);
    assert.deepEqual(await p.evaluate(()=>[
        +document.querySelector("canvas").dataset.frame,testAudio.state,log4.preClick.length
    ]),[1,"suspended",0]);
    if(s.id==="onion")await btn.click();
    else await p.mouse.click(20,20);
    await p.waitForFunction(()=>log4.starts.some(x=>x.duration>15),undefined,{timeout:2000});
    assert.equal(await btn.count(),0);
    // Repeated running notifications must not replace an active source.
    await p.evaluate(()=>window.testAudio.dispatchEvent(new Event("statechange")));
    await waitFrame(s.menu);
    await p.waitForTimeout(500);
    const log=await p.evaluate(()=>log4);
    const {track}=readScene(new URL(p.url()));
    const streams=log.starts.filter(v=>v.duration>15);
    assert.equal(streams.length,1);
    const stream=streams[0],n=stream.frame;
    assert.equal(n,1,"opening must start from the first frame");
    const [when,offset]=stream.args;
    const subframe=offset-track.offsets[n-1]/track.rate;
    assert.ok(Math.abs(subframe)<.015,"opening lost its first samples: "+subframe);
    const end=(s.exit-2)/s.fps;
    const planned=1000*(stream.args[2]+subframe+(n-1)/s.fps-end);
    assert.ok(Math.abs(planned)<.01,"wrong scheduled end "+planned);
    const error=1000*(stream.stop-when+subframe+(n-1)/s.fps-end);
    assert.ok(Math.abs(error)<80,"StopSounds error "+error);
    const peak=Math.max(...log.peaks.map(p=>p[1]));
    assert.ok(peak>.01 && log.peaks.slice(-12).every(([,v])=>v<.001),"missing sound or menu leakage");
    await p.mouse.click(...s.start);
    await waitFrame(s.first);
    const next=await p.evaluate(()=>log4.starts.filter(v=>v.duration>15));
    assert.equal(next.length,2);
    assert.equal(next[1].frame,s.first);
    assert.ok(next[1].args[0]>=stream.stop);
    assert.deepEqual(errors,[]);
    await p.close();
    return {id:s.id,gestureFrame:n,sampleOffset:offset,peak,stopErrorMs:+error.toFixed(3),first:next[1].frame};
}

// Without the prompt, let silent frames pass and join the stream at the current frame.
async function checkDirect(browser,s){
    const p=await browser.newPage({offline:true,viewport:{width:s.width,height:s.height}});
    const errors=[];
    p.on("pageerror",e=>errors.push(e.message));
    await p.addInitScript(monitor);
    await p.goto(exportUrl(s,"direct"));
    await p.waitForFunction(()=>+document.querySelector("canvas").dataset.frame>=6,undefined,{timeout:5000});
    assert.equal(await p.locator("#play-prompt").count(),0);
    assert.equal(await p.evaluate(()=>testAudio.state),"suspended");
    await p.mouse.click(20,20);
    await p.waitForFunction(()=>log4.peaks.some(([,v])=>v>.01),undefined,{timeout:3500});
    const {frame,args}=await p.evaluate(()=>[...log4.preClick,...log4.starts].find(v=>v.duration>15));
    const {rate,offsets}=readScene(new URL(p.url())).track;
    const offset=args[1],expected=offsets[frame-1]/rate;
    assert.ok(frame>=6 && Math.abs(offset-expected)<1/s.fps+.05,"wrong audio offset "+offset);
    assert.deepEqual(errors,[]);
    await p.close();
    return {id:s.id,frame,offset};
}

// Start via keyboard so the first pointer release still measures PLAY.
// Simulate an audio interruption and fast-forward only the opening.
function skipIntro(){
    const now=performance.now.bind(performance),raf=requestAnimationFrame.bind(window);
    let bias=0;
    performance.now=()=>now()+bias;
    window.toMenu=async seconds=>{
        await testAudio.suspend();
        await new Promise(resolve=>raf(resolve));
        bias+=seconds*1000;
        return new Promise(resolve=>raf(()=>raf(()=>resolve())));
    };
}

async function interruptOpening(browser,s,delay) {
    const p=await browser.newPage({offline:true,viewport:{width:s.width,height:s.height},deviceScaleFactor:1.75});
    try {
        await p.addInitScript(monitor);
        await p.addInitScript(skipIntro);
        await p.goto(exportUrl(s,"offline"));
        await p.waitForFunction(n=>+document.querySelector("canvas").dataset.audio===n,s.buffers);
        await p.getByRole("button",{name:"播放",exact:true}).press("Enter");
        await p.waitForFunction(()=>log4.preClick.some(v=>v.frame===1 && v.duration>15));
        await p.evaluate(seconds=>toMenu(seconds),(s.menu-2)/s.fps);
        await p.waitForFunction(n=>+document.querySelector("canvas").dataset.frame===n,s.menu,{timeout:2000});
        await p.mouse.click(...s.start,{delay});
        // Measure duplicate starts for a full 420 ms after the device resumes.
        // The stream must still start on the first movie frame, even on a busy host.
        await p.waitForFunction(()=>testAudio.state==="running",undefined,{timeout:2000});
        await p.waitForTimeout(420);
        return await p.evaluate(()=>({states:log4.states,streams:log4.starts.filter(v=>v.duration>15)}));
    } finally {await p.close()}
}

async function checkStartup(browser,cases) {
    const mealOnly=process.argv.includes("--meal"),timed=process.argv.includes("--timed");
    const delays=!mealOnly ? [0,0,0,0,0,10,50,120] :
        timed ? [25,30,35,40,45,50,55,60,45,50,55,60,40,50,60,70] : Array(16).fill(0);
    const file=!mealOnly ? "startup.json" : timed ? "startup-timed.json" : "startup-meal.json";
    const results=[];
    for(const s of cases) {
        if(mealOnly && s.id!=="meal")continue;
        for(const delay of delays) {
            const log=await interruptOpening(browser,s,delay);
            results.push({id:s.id,delay,...log});
            fs.writeFileSync(path.join(work,file),JSON.stringify(results,null,2));
            assert.equal(log.streams.length,1,JSON.stringify(log));
            assert.equal(log.streams[0].frame,s.first,JSON.stringify(log));
        }
    }
    assert.equal(results.length,16);
    console.log("PASS",results.length,"starts, no immediate replacements");
}

(async()=>{
    const cases=require("../fixtures/cases.json");
    const browser=await chromium.launch({channel:process.env.BROWSER_CHANNEL||"msedge",headless:true,
        args:["--autoplay-policy=document-user-activation-required"]});
    try{
        if(process.argv.includes("--startup")) {
            await checkStartup(browser,cases);
            return;
        }
        const root=path.resolve(__dirname,"../..");
        await checkPromptLanguage(browser,cases[0]);
        execFileSync(path.join(root,"bin/swf2html.exe"),["--lang=zh","--no-play-button","-q","-d",path.join(work,"direct"),
            ...cases.map(s=>path.join(root,"examples/real",s.file))]);
        console.log("PASS direct playback",await Promise.all(cases.map(s=>checkDirect(browser,s))));
        const results=await Promise.all(cases.map(s=>check(browser,s)));
        fs.writeFileSync(path.join(work,"opening.json"),JSON.stringify(results,null,2));
        console.log("PASS opening sound",results);
    }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
