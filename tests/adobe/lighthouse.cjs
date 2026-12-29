// Browser half of the Adobe Player comparison. Run in the project root.
const { chromium } = require("playwright");
const { pathToFileURL } = require("node:url");
const fs = require("node:fs");
const assert = require("node:assert/strict");
const dir = ".build/adobe32/";
const {withSameDepth} = require("../fixtures/lighthouse.cjs");
fs.mkdirSync(dir,{recursive:true});
withSameDepth(async name=>{
    const file=pathToFileURL(name+".html").href;
    const browser=await chromium.launch({headless:true,channel:process.env.BROWSER_CHANNEL||"msedge"});
    try {
        console.log(browser.version());
        const p=await browser.newPage({offline:true,viewport:{width:880,height:540},deviceScaleFactor:1.75});
        const requests=[],errors=[],observations=[];
        p.on("request",r=>requests.push(r.url()));
        p.on("pageerror",e=>errors.push(e.message));
        await p.goto(file);
        await p.waitForSelector("canvas[data-frame]");
        async function shot(name) {
            const stats=await p.evaluate(()=>{
                const c=document.querySelector("canvas"),g=c.getContext("2d");
                const pt=(x,y)=>Array.from(g.getImageData(Math.round(x*1.75),Math.round(y*1.75),1,1).data).slice(0,3);
                return [c.width,c.height,c.dataset.frame,pt(405,197),pt(293,164),document.querySelector("#notice").textContent,window.getSelection().toString()];
            });
            observations.push([name,...stats]);console.log(name,JSON.stringify(stats));
            await p.screenshot({path:dir+"html-"+name+".png"});
        }
        const stop=async name=>{await p.waitForTimeout(260);await shot(name)};
        await shot("on");
        const log=[],epoch=Date.now();
        for(let i=0;i<34;i++) {
            const wait=epoch+i*455-Date.now();
            if(wait>0)await p.waitForTimeout(wait);
            const now=Date.now();
            await p.screenshot({path:dir+"html-sweep"+i+".png"});
            log.push([i,now,Date.now()]);
        }
        fs.writeFileSync(dir+"html-sweep.json",JSON.stringify(log));
        await p.mouse.move(138,490);await p.mouse.down();await p.mouse.move(402,371,{steps:12});await p.mouse.up();
        await stop("cancel");
        await p.mouse.click(139,491);await stop("off");
        await p.mouse.click(766,491);await stop("dawn");
        await p.keyboard.press("KeyA");await stop("key-a");
        await p.keyboard.press("Escape");await p.keyboard.press("Space");await stop("space");
        await p.mouse.click(708,493);await stop("return");
        await p.waitForTimeout(1500);await shot("return-hold");
        await p.mouse.move(75,491);await p.mouse.down();await p.mouse.move(144,491,{steps:10});await p.mouse.up();
        await stop("cross");
        await p.mouse.click(75,492);await stop("power3");
        await p.mouse.click(764,492);await stop("dawn2");
        await p.mouse.click(772,491);await stop("back");
        await p.mouse.move(49,55);await p.mouse.down();await p.mouse.move(199,55,{steps:10});await p.mouse.up();
        await stop("select");
        assert.deepEqual(requests,[file]);
        assert.deepEqual(errors,[]);
        fs.writeFileSync(dir+"html-observations.json",JSON.stringify({version:browser.version(),observations},null,2));
    } finally {await browser.close()}
}).catch(e=>{ console.error(e);process.exitCode=1 });
