// Browser acceptance tests use only visible pixels, native controls and a
// controlled clock. Nothing is injected into the exported player itself.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { chromium } = require("playwright");
const { readScene, sceneJson } = require("./scene.cjs");

function clock() {
    let seconds=0, batch=[];
    window.requestAnimationFrame=f=>batch.push(f);
    window.performance.now=()=>seconds*1000;
    const Native=window.AudioContext;
    window.AudioContext=class extends Native {
        constructor() {
            super();
            Object.defineProperty(this,"currentTime",{get:()=>seconds});
        }
    };
    window.advanceFrames=(n,fps)=>{
        for(let i=0;i<n;i++) {
            seconds+=1/fps;
            const queue=batch;
            batch=[];
            for(const fn of queue) fn(seconds*1000+0.01);
        }
    };
    window.pixel=(x,y)=>Array.from(document.querySelector("canvas").getContext("2d").getImageData(x,y,1,1).data);
}

async function open(browser,file,width,height,locale) {
    const swf=file.replace(/\.html$/i,".swf");
    if (fs.existsSync(swf)) {
        const html=fs.readFileSync(file), input=fs.readFileSync(swf);
        const json=Buffer.from(sceneJson(html.toString("utf8")));
        for(const bytes of [html,json]) {
            assert.ok(!bytes.includes(input) && !bytes.includes(input.toString("base64")),file+" contains its input");
        }
    }
    const page=await browser.newPage({offline:true,locale,viewport:{width,height}});
    const errors=[], requests=[];
    page.on("pageerror",err=>{console.error(err);errors.push(err.message)});
    page.on("request",r=>requests.push(r.url()));
    await page.addInitScript(clock);
    const url=pathToFileURL(file).href;
    await page.goto(url);
    await page.waitForFunction(()=>{
        const c=document.querySelector("canvas");
        return c?.dataset.frame && c.dataset.audio!==undefined;
    },undefined,{polling:20,timeout:7000});
    page.finish=async()=>{
        assert.deepEqual(errors,[]);
        assert.deepEqual(requests,[url]);
        await page.close();
    };
    return page;
}

async function demo(browser) {
    const page=await open(browser,"examples/双轨实验室.html",800,500);
    const px=(x,y)=>page.evaluate(([x,y])=>pixel(x,y),[x,y]);
    const advance=n=>page.evaluate(n=>advanceFrames(n,24),n);
    const command=async x=>{
        await page.mouse.click(x,399);
        await page.mouse.move(5,5);
        await page.waitForTimeout(40);
    };
    const markers=()=>page.evaluate(()=>{
        const data=document.querySelector("canvas").getContext("2d").getImageData(0,0,800,500).data;
        function centroid(cx,moon){
            let n=0,sx=0,sy=0;
            for(let y=111;y<363;y++) for(let x=cx-129;x<cx+129;x++) {
                const i=(800*y+x)*4, r=data[i],g=data[i+1],b=data[i+2];
                if (moon ? r===255 && g===207 && b===119 : r===239 && g===250 && b===255) {
                    sx+=x;sy+=y;n++;
                }
            }
            if(n<20)throw Error("Missing orbit marker");
            return [Math.round(sx/n)-cx,Math.round(sy/n)-237];
        }
        return [centroid(220,false),centroid(580,false),centroid(220,true)];
    });
    assert.ok((await px(43,37))[0]>200,"custom embedded O contour");
    assert.ok((await px(52,37))[0]<40,"custom embedded O counter");
    assert.ok((await px(220,237))[1]>125,"clipped PNG planet");
    assert.notDeepEqual(await px(220,237),await px(220,240),"tiled alpha texture");
    assert.ok((await px(186,202))[1]<80,"mask cuts texture corners");
    const initial=await markers();
    assert.deepEqual(initial[0],initial[1]);
    await advance(12);
    const before=await markers();
    assert.notDeepEqual(before[0],initial[0],"children run under stopped root");
    await command(158);
    await advance(20);
    const paused=await markers();
    assert.deepEqual(paused[0],before[0],"one instance paused");
    assert.notDeepEqual(paused[1],before[1],"second instance keeps moving");
    assert.notDeepEqual(paused[2],before[2],"grandchild keeps moving");
    await command(220);
    await advance(12);
    assert.notDeepEqual((await markers())[0],paused[0]);
    await command(282);
    assert.deepEqual((await markers())[0],initial[0],"local frame label reset");
    await advance(168);
    assert.deepEqual((await markers())[0],initial[0],"loop period");
    await page.mouse.click(220,100);
    const input=page.locator("input");
    assert.equal(await input.inputValue(),"星轨  A");
    await input.fill("星云 09");
    await input.press("Enter");
    await advance(7);
    await page.mouse.click(220,100);
    assert.equal(await input.inputValue(),"星云 09");
    await input.press("Escape");
    await page.mouse.click(580,100);
    assert.equal(await input.inputValue(),"星轨  B");
    await input.press("Escape");
    await page.finish();
    console.log("PASS embedded font, bitmap clipping, tiled alpha, editable Chinese, independent playheads, label, loop");
}

async function lifetime(browser) {
    const page=await open(browser,".build/fixtures/lifetime.html",240,120);
    const step=async(n=1)=>page.evaluate(n=>advanceFrames(n,12),n);
    async function check(x,y,filled=true) {
        const rgb=await page.evaluate(([x,y])=>pixel(x,y).slice(0,3),[x,y]);
        assert.deepEqual(rgb,filled?[220,64,96]:[255,255,255],"placement at "+x+","+y);
    }
    await check(16,16);
    await step();
    await check(46,16);
    await check(136,16);
    await step();
    await check(46,16,false);
    await check(156,16);
    await step();
    await check(94,16);
    await check(176,16);
    await step();
    await check(94,36);
    await check(176,16);
    await step(7);
    await check(94,56);
    await check(176,16);
    assert.equal(await page.locator("#notice").textContent(),"");
    await page.mouse.click(40,85);
    assert.equal(await page.locator("input").inputValue(),"第二帧");
    await page.finish();
    console.log("PASS staggered instances, depth edits, removal, rotated re-placement, local function, branch, text assignment");
}

async function missingBitmap(browser) {
    const page=await open(browser,".build/fixtures/missing-bitmap.html",80,20);
    const rows=await page.evaluate(()=>{
        const read=()=>[+document.querySelector("canvas").dataset.frame,
            ...[10,30,50,70].map(x=>pixel(x,10).slice(0,3))];
        const result=[read()];
        for(let i=0;i<2;i++){
            advanceFrames(1,10);
            result.push(read());
        }
        return result;
    });
    const bg=[255,255,255],valid=[20,160,80],missing=[255,0,0];
    assert.deepEqual(rows,[[1,bg,bg,bg,valid],[2,missing,missing,bg,valid],[3,missing,missing,valid,bg]]);
    await page.finish();
    console.log("PASS missing bitmap fills, valid texture and subsequent frame");
}

async function formats(browser) {
    const names=["BitmapLineStyle","DefineBits-JpegTables-MX","DefineBitsJpeg2-MX","DefineBitsJpeg3",
        "DefineBitsLossless","DefineBitsLossless2","DefineEditText-MX","DefineFont-MX","DefineText2-MX",
        "DefineFont2-CS6","DefineFont3-CS6","DefineFont3-DeviceText","DefineFont4","DefineSprite"];
    for(const name of names) {
        const file=".build/fixtures/"+name+".html";
        const page=await open(browser,file,550,400);
        const result=await page.evaluate(scene=>{
            const canvas=document.querySelector("canvas");
            const rgba=canvas.getContext("2d").getImageData(0,0,550,400).data;
            let changes=0;
            for(let i=0;i<rgba.length;i+=4) {
                if (rgba[i]!==scene.background[0] || rgba[i+1]!==scene.background[1] || rgba[i+2]!==scene.background[2]) changes++;
            }
            return {changes,images:Object.values(scene.images||{}),text:Object.keys(scene.text||{}).length,
                font:Object.values(scene.fonts||{})[0]?.em};
        },readScene(file));
        if(name!=="DefineSprite") assert.ok(result.changes>5,name+" rendered no content");
        if(name.startsWith("DefineBits")||name==="BitmapLineStyle") {
            assert.equal(result.images.length,1);
            assert.ok(result.images[0].startsWith("iVBORw0KGgo"));
        }
        if(name==="DefineText2-MX" || name==="DefineFont-MX") assert.equal(result.text,1);
        if(name==="DefineFont3-CS6") assert.equal(result.font,20480);
        await page.finish();
    }
    console.log("PASS",names.length,"library fixtures, offline load and visible content");
}

async function playthrough(browser,folder,sample){
    const {file,width,height,start,last,fps,exit:entry}=sample;
    const page=await open(browser,path.join(folder,path.parse(file).name+".html"),width,height);
    const snap=async count=>page.evaluate(async({count,fps})=>{
        const canvas=document.querySelector("canvas");
        const ctx=canvas.getContext("2d");
        const hashes=[];
        for(let i=0;i<count;i++) {
            const buf=ctx.getImageData(0,0,canvas.width,canvas.height).data;
            const digest=await crypto.subtle.digest("SHA-256",buf);
            hashes.push([+canvas.dataset.frame,BufferHex(digest)]);
            advanceFrames(1,fps);
        }
        function BufferHex(a){return Array.from(new Uint8Array(a),x=>x.toString(16).padStart(2,"0")).join("")}
        return hashes;
    },{count,fps});
    // Compare from the old export's entry point, after the new opening loop.
    if(await page.evaluate(()=>+document.querySelector("canvas").dataset.frame===1))
        await page.evaluate(([n,fps])=>advanceFrames(n,fps),[entry-2,fps]);
    assert.equal(await page.evaluate(()=>+document.querySelector("canvas").dataset.frame),entry);
    const before=await snap(3);
    await page.mouse.click(...start);
    await page.mouse.move(5,5);
    await page.waitForFunction(n=>+document.querySelector("canvas").dataset.frame===n,sample.first,{polling:15,timeout:1200});
    const first=await page.evaluate(()=>+document.querySelector("canvas").dataset.frame);
    assert.equal(first,sample.first);
    const after=await snap(last-first+1);
    for(const [i,[n]] of after.entries()) assert.equal(n,first+i);
    await page.finish();
    return before.concat(after);
}
async function regression(browser) {
    const before=process.env.BASELINE||"tests/baselines/html", after=process.env.MOVIES||"examples/real";
    function data(folder,name) {
        return readScene(path.join(folder,name+".html"));
    }
    for(const sample of require("../fixtures/cases.json")) {
        const name=path.parse(sample.file).name;
        const oldScene=data(before,name),currentScene=data(after,name);
        const guard=[{program:[{wait:sample.wait,skip:2},{frame:sample.exit-1},"play"]}];
        assert.deepEqual(currentScene.timeline[0][2],guard);
        if(!oldScene.timeline[0][2][0].program){
            assert.deepEqual(oldScene.timeline[0][2],guard[0].program.slice(1));
            oldScene.timeline[0][2]=guard;
        }
        for (const prop of ["shapes","track","sounds","buttons","clips","timeline"]) {
            assert.deepEqual(currentScene[prop],oldScene[prop],name+" changed "+prop);
        }
        const old=await playthrough(browser,before,sample);
        const current=await playthrough(browser,after,sample);
        assert.equal(current.length,old.length);
        for (const [i,pair] of old.entries()) assert.deepEqual(current[i],pair,name+" frame "+pair[0]);
        console.log("PASS",name,current.length,"rendered frames byte-identical to baseline");
    }
}

module.exports={clock,open};
if (require.main===module) (async()=>{
    const browser=await chromium.launch({channel:process.env.BROWSER_CHANNEL||"msedge",headless:true,
        args:["--autoplay-policy=no-user-gesture-required"]});
    try {
        if(!process.argv.includes("--baseline-only")) await demo(browser);
        if(process.argv.includes("--formats")) { await lifetime(browser); await missingBitmap(browser); await formats(browser) }
        if(process.argv.includes("--baseline")||process.argv.includes("--baseline-only")) await regression(browser);
    } finally {await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
