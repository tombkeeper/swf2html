// Optional independent visual oracle. Use a local Ruffle selfhosted build.
// Only the test page sees source tags. Stop the main timeline on the requested
// frame without running scripts, so slow test machines yield the same image.
const {chromium} = require("playwright");
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const base = process.env.RUFFLE_PATH || ".build/ruffle";
const out = ".build/images";
fs.mkdirSync(out,{recursive:true});

function still(file, frame) {
    let src = fs.readFileSync(file);
    if (src.toString("ascii",0,2) === "MZ")
        src = src.subarray(src.length-8-src.readUInt32LE(src.length-4),-8);
    assert.equal(src.toString("ascii",0,3),"FWS");
    let pos = 8+Math.ceil((5+4*(src[8]>>3))/8)+4;
    const tags = [Buffer.from(src.subarray(0,pos))];
    // Collapse earlier frames into one display-list update for these two
    // samples, whose only nested timeline is a one-frame sprite.
    let current = 0;
    while (pos<src.length) {
        const start = pos;
        const h=src.readUInt16LE(pos);
        pos+=2;
        const type=h>>>6;
        let n=h&63;
        if(n===63){n=src.readUInt32LE(pos);pos+=4}
        pos+=n;
        if(type===1 && ++current===frame) break;
        if (![0,1,12,14,15,17,18,19,45].includes(type)) tags.push(src.subarray(start,pos));
    }
    assert.equal(current,frame);
    tags[0].writeUInt16LE(1,tags[0].length-2);
    // stop, end actions, ShowFrame, End
    tags.push(Buffer.from([2,3,7,0,64,0,0,0]));
    const data=Buffer.concat(tags);
    data.writeUInt32LE(data.length,4);
    return data;
}
(async()=>{
    const browser=await chromium.launch({channel:process.env.BROWSER_CHANNEL || "msedge",headless:true});
    try {
        for (const {id:movie,file,width,height,shots:frames} of require("../fixtures/cases.json")) {
            const page=await browser.newPage({viewport:{width,height}});
            page.on("pageerror",e=>console.error(e.message));
            let source;
            await page.route("**/*",route=>{
                const url = new URL(route.request().url());
                if(url.origin!=="http://test.local")return route.abort();
                const name=path.basename(url.pathname);
                if(name==="index.html")return route.fulfill({contentType:"text/html",body:
                   '<style>body{margin:0}ruffle-player{display:block;width:100vw;height:100vh}</style><script src="/ruffle.js"></script>'});
                if(name==="frame.swf")return route.fulfill({contentType:"application/x-shockwave-flash",body:source});
                if(name==="ruffle.js" || /^ruffle_web.*\.wasm$/.test(name))
                    return route.fulfill({path:path.join(base,name)});
                return route.abort();
            });
            await page.goto("http://test.local/index.html");
            await page.evaluate(()=>{
                window.player=window.RufflePlayer.newest().createPlayer();
                document.body.appendChild(player);
            });
            for(const frame of frames) {
                source=still(path.join("examples/real",file),frame);
                await page.evaluate(async()=>{
                    await player.ruffle().load({url:"frame.swf",autoplay:"on",unmuteOverlay:"hidden",splashScreen:false,
                        allowScriptAccess:false,openUrlMode:"deny",preferredRenderer:"canvas",logLevel:"error"});
                });
                await page.waitForFunction(()=>player.ruffle().metadata?.numFrames===1,{},{timeout:10000});
                await page.waitForTimeout(375);
                await page.screenshot({path:out+"/"+movie+"-ref-"+frame+".png"});
                console.log("reference",movie,frame);
            }
            await page.close();
        }
    } finally {await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
