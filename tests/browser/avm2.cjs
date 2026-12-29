// Exercise the exported pages through normal DOM input and visible canvas
// pixels. The local reference player is used only by the optional oracle.
const assert=require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");
const {pathToFileURL}=require("node:url");
const {chromium}=require("playwright");
const {open}=require("./rendering.cjs");
const {sceneJson,readScene}=require("./scene.cjs");
const {withSameDepth}=require("../fixtures/lighthouse.cjs");
const images=".build/images";
const fixtures=".build/fixtures";
const base=process.env.BASELINE||"tests/baselines/html";
const example="examples/月岬灯塔";
const viewport={width:880,height:540};
fs.mkdirSync(images,{recursive:true});

function verifyExport(name){
    const swf=fs.readFileSync(name+".swf"),page=fs.readFileSync(name+".html","utf8");
    const json=sceneJson(page),scene=JSON.parse(json);
    assert.ok(scene.avm2?.modules.length);
    assert.ok(!page.includes(swf.toString("base64")) && !json.includes(swf.toString("base64")));
    assert.doesNotMatch(page,/RufflePlayer|eval\(|new Function\(/);
    assert.equal(swf.toString("ascii",0,3),"FWS");
    let p=8+Math.ceil((5+4*(swf[8]>>3))/8)+4,count=0;
    while(p<swf.length){
        const h=swf.readUInt16LE(p);p+=2;
        const tag=h>>>6;
        let len=h&63;
        if(len===63){len=swf.readUInt32LE(p);p+=4}
        if(tag===72||tag===82){
            const from=tag===72?p:swf.indexOf(0,p+4)+1;
            const abc=swf.subarray(from,p+len);
            for(const data of [page,json]) {
                assert.ok(!data.includes(abc.toString("base64")) && !Buffer.from(data).includes(abc));
            }
            count++;
        }
        p+=len;
    }
    assert.equal(count,scene.avm2.modules.length);
    for (const mod of scene.avm2.modules) {
        for (const method of mod.methods){
            assert.ok(method.code.every(row=>typeof row[0]==="string"));
        }
    }
    return scene;
}
async function canvasHash(p,rect){
    return p.evaluate(async ([x,y,w,h])=>{
        const c=document.querySelector("canvas").getContext("2d");
        return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",c.getImageData(x,y,w,h).data)));
    },rect);
}
async function lighthouse(browser, name=example){
    const scene=verifyExport(name);
    assert.equal(scene.avm2.links[0],"Lighthouse");
    assert.ok(!scene.warnings);
    const [[night],[remove,dawn]]=scene.timeline.map(frame=>frame[0]);
    assert.equal(night[0],1,"night starts at depth 1");
    assert.deepEqual(remove,[1],"remove night before placing dawn");
    assert.equal(dawn[0],name===example?2:1,"dawn depth");
    const tmp=fs.mkdtempSync(".build/alone-"),file=path.join(tmp,"test.html");
    try {
        fs.copyFileSync(name+".html",file);
        await checkLighthouse(browser,file,name);
    } finally {
        fs.rmSync(file,{force:true});
        fs.rmdirSync(tmp);
    }
}
async function checkLighthouse(browser,file,name){
    const page=await open(browser,file,880,540);
    const step=n=>page.evaluate(n=>advanceFrames(n,24),n);
    const frame=()=>page.locator("canvas").getAttribute("data-frame");
    const beam=()=>canvasHash(page,[355,5,395,250]);
    const counter=()=>canvasHash(page,[248,470,130,50]);
    const lamp=()=>page.evaluate(()=>pixel(293,164));
    const prefix=name===example?"lighthouse-":"lighthouse-same-depth-";
    const shot=state=>page.screenshot({path:path.join(images,prefix+state+".png")});
    const coast=()=>canvasHash(page,[0,120,220,300]); // outside the beam and frame label
    const sky=()=>canvasHash(page,[0,0,880,444]);
    const click=async(x,y)=>{await page.mouse.click(x,y);await page.mouse.move(45,100);await page.waitForTimeout(50)};
    await step(8);
    assert.equal(await frame(),"1");
    const nightCoast=await coast();
    const on=await lamp(),before=await beam(),zero=await counter();
    assert.ok(on[2]>185);
    await shot("on");
    await step(25);
    assert.notDeepEqual(await beam(),before,"ENTER_FRAME rotates the beam under stop()");
    assert.equal(await frame(),"1");
    await page.mouse.move(128,490);
    await page.mouse.down();await page.mouse.move(400,490);await page.mouse.up();
    assert.deepEqual(await counter(),zero,"release outside cancels click");
    await click(135,491);
    const off=await lamp(),one=await counter(),still=await beam();
    assert.notDeepEqual(on,off,"click on nested label bubbles to power");
    assert.notDeepEqual(zero,one);
    await step(60);
    assert.deepEqual(await beam(),still,"removeEventListener leaves scene at rest");
    await shot("off");
    const nightSky=await sky();
    await click(752,492);
    assert.equal(await frame(),"2");
    assert.notDeepEqual(await coast(),nightCoast,"dawn must change the scenery");
    assert.deepEqual(await counter(),one,"persistent slot and text across gotoAndStop");
    await step(4);
    assert.equal(await frame(),"2");
    await shot("dawn");
    const dawnSky=await sky();
    await click(752,492);
    assert.equal(await frame(),"1");
    assert.deepEqual(await sky(),nightSky,"night artwork must return, not just the frame number");
    assert.deepEqual(await counter(),one);
    await click(752,492);
    assert.deepEqual(await sky(),dawnSky,"second visit to dawn");
    await page.keyboard.press("KeyA");
    assert.deepEqual(await counter(),one,"conditional ignores unrelated keys");
    await page.keyboard.press("Space");
    assert.deepEqual(await lamp(),on);
    assert.notDeepEqual(await counter(),one);
    const again=await beam();
    await step(25);
    assert.notDeepEqual(await beam(),again,"reinstalled ENTER_FRAME callback");
    await click(752,492);
    assert.equal(await frame(),"1");
    assert.deepEqual(await coast(),nightCoast,"night must return with the beam active");
    const two=await counter();
    await click(77,492);
    assert.notDeepEqual(await counter(),two);
    assert.deepEqual(await lamp(),off);
    assert.equal(await page.locator("#notice").textContent(),"");
    await page.finish();
    console.log("PASS",name,"AS3 class, frame scripts, sky pixels, events, text, offline HTML with no ABC");
}
async function touch(browser) {
    const p=await browser.newPage({offline:true,viewport:{width:390,height:844},hasTouch:true,isMobile:true,deviceScaleFactor:2});
    const errors=[];
    p.on("pageerror",e=>errors.push(e.message));
    await p.goto(pathToFileURL(example+".html").href);
    await p.waitForSelector("canvas[data-frame]");
    const c=p.locator("canvas");
    const blue=()=>c.evaluate(el=>el.getContext("2d").getImageData(
        Math.round(293*el.width/880),Math.round(164*el.height/540),1,1).data[2]);
    async function tap(x,y) {
        const rect=await c.boundingBox();
        await p.touchscreen.tap(rect.x+rect.width*x/880,rect.y+rect.height*y/540);
        await p.waitForTimeout(180);
    }
    assert.ok(await blue()>185);
    await tap(137,492);
    assert.ok(await blue()<140);
    await tap(750,492);
    assert.equal(await c.getAttribute("data-frame"),"2");
    await p.setViewportSize({width:844,height:390});
    await p.waitForTimeout(200);
    await tap(72,492);
    assert.ok(await blue()>185);
    await tap(760,492);
    assert.equal(await c.getAttribute("data-frame"),"1");
    assert.deepEqual(errors,[]);
    await p.close();
    console.log("PASS AS3 portrait, landscape, high DPI and touch after resize");
}
async function synthetic(browser) {
    for(const name of ["graphics","limits"]){
        const file=path.join(fixtures,name);
        const scene=verifyExport(file);
        assert.equal(Object.keys(scene.shapes).length,0);
        const p=await open(browser,file+".html",80,40,"zh-TW");
        if(name==="limits"){
            assert.match(await p.locator("#notice").textContent(),/步数超限/);
        } else {
            const dot=x=>p.evaluate(x=>pixel(x,20),x);
            assert.deepEqual(await dot(10),[0,0,114,255]);
            await p.mouse.click(10,20);
            assert.deepEqual(await dot(10),[255,255,255,255]);
            assert.deepEqual(await dot(52),[0,0,114,255]);
            assert.equal(await p.locator("#notice").textContent(),"");
        }
        await p.finish();
    }
    const en=await open(browser,path.join(fixtures,"limits.html"),80,40,"en-US");
    assert.match(await en.locator("#notice").textContent(),/AS3 instruction limit exceeded/);
    await en.finish();
    console.log("PASS legacy DoABC, new Sprite, addChild, graphics, mouse currentTarget, bilingual execution limit");
}
async function library(browser) {
    const names=["Avm2DefaultValue","Avm2Dummy","SymbolClass","DefineBitsJpeg3","DefineBitsLossless","DefineBitsLossless2","DefineFont4"];
    for(const name of names) {
        const p=await browser.newPage({offline:true,locale:"en-US",viewport:{width:550,height:400}});
        const logs=[],warnings=[],errors=[],requests=[];
        p.on("pageerror",e=>errors.push(e.message));
        p.on("request",r=>requests.push(r.url()));
        p.on("console",m=>(m.type()==="log"?logs:warnings).push(m.text()));
        const url=pathToFileURL(path.join(fixtures,name+".html")).href;
        await p.goto(url);
        await p.waitForSelector("canvas[data-frame]");
        const scene=readScene(path.join(fixtures,name+".html"));
        const notice=await p.locator("#notice").textContent();
        assert.ok(scene.avm2.modules.length>=1 && !notice,name+" "+notice);
        assert.deepEqual(errors,[]);assert.deepEqual(requests,[url]);
        if(name==="Avm2Dummy"){
            assert.deepEqual(logs,["Test"]);
            assert.match(warnings.join(" "),/no class definition for Avm2Test/);
            const zh=await browser.newPage({offline:true,locale:"zh-CN"});
            const messages=[];
            zh.on("console",m=>messages.push(m.text()));
            await zh.goto(url);
            await zh.waitForSelector("canvas[data-frame]");
            assert.ok(messages.includes("Test"),"ActionScript trace text changed");
            assert.match(messages.join(" "),/找不到类 Avm2Test 的定义/);
            await zh.close();
        } else assert.deepEqual(warnings.filter(w=>w.includes("AS3")),[]);
        await p.close();
    }
    console.log("PASS",names.length,"ABC library fixtures including a package-level function and symbol classes");
}
async function regression(browser){
    const files=fs.readdirSync(base).filter(f=>f.endsWith(".html") && !["霸王餐.html","可恶洋葱.html"].includes(f));
    async function frames(file,w,h,n){
        const p=await open(browser,file,w,h);
        const hashes=await p.evaluate(async n=>{
            const result=[],c=document.querySelector("canvas"),g=c.getContext("2d");
            for (let i=0;i<n;i++){
                result.push(Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",g.getImageData(0,0,c.width,c.height).data))));
                advanceFrames(1,n===168?24:12);
            }
            return result;
        },n);
        await p.finish();
        return hashes;
    }
    assert.equal(files.length,16);
    for(const file of files){
        const demo=file==="双轨实验室.html";
        const spec=demo?[800,500,168]:file==="lifetime.html"?[240,120,12]:[550,400,1];
        const old=await frames(path.join(base,file),...spec);
        const now=await frames(path.join(demo?"examples":fixtures,file),...spec);
        assert.deepEqual(now,old,"rendering changed "+file);
    }
    console.log("PASS rendering baseline: 168 demo frames, 12 lifetime states, 14 format scenes");
}

async function reference(browser){
    const playerRoot=process.env.RUFFLE_PATH||".build/ruffle";
    const p=await browser.newPage({viewport});
    await p.route("**/*",r=>{
        const url=new URL(r.request().url()),file=path.basename(url.pathname);
        if(url.origin!=="http://test.local")return r.abort();
        if(file==="index.html")return r.fulfill({contentType:"text/html",body:
            '<style>body{margin:0}ruffle-player{display:block;width:100vw;height:100vh}</style><script src="/ruffle.js"></script>'});
        if(file==="movie.swf")return r.fulfill({contentType:"application/x-shockwave-flash",body:fs.readFileSync(example+".swf")});
        if(file==="ruffle.js" || /^ruffle_web.*\.wasm$/.test(file))return r.fulfill({path:path.join(playerRoot,file)});
        return r.abort();
    });
    await p.goto("http://test.local/index.html");
    await p.evaluate(async()=>{
        window.player=window.RufflePlayer.newest().createPlayer();
        document.body.appendChild(player);
        await player.ruffle().load({url:"movie.swf",autoplay:"on",unmuteOverlay:"hidden",splashScreen:false,
            allowScriptAccess:false,openUrlMode:"deny",preferredRenderer:"canvas",logLevel:"error"});
    });
    await p.waitForFunction(()=>player.ruffle().metadata?.numFrames===2);
    await p.waitForTimeout(620);
    for(const [label,action] of [["on",()=>{}],["off",()=>p.mouse.click(135,491)],
            ["dawn",()=>p.mouse.click(752,492)],["space",()=>p.keyboard.press("Space")]]) {
        await action();
        await p.waitForTimeout(270);
        await p.screenshot({path:path.join(images,"source-"+label+".png")});
    }
    await p.close();
    console.log("Captured live Ruffle reference with original AS3 enabled");
}
(async()=>{
    const browser=await chromium.launch({channel:process.env.BROWSER_CHANNEL||"msedge",headless:true});
    try {
        await lighthouse(browser);
        await withSameDepth(name=>lighthouse(browser,name));
        await touch(browser);
        await synthetic(browser);
        await library(browser);
        if(process.argv.includes("--baseline"))await regression(browser);
        if(process.argv.includes("--reference"))await reference(browser);
    } finally {await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
