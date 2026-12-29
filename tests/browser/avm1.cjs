// Isolate AVM1 control flow from audio and drawing. Only execute the local
// TypeScript runtime. Programs below consist of data, like an exported scene.
const assert=require("node:assert/strict");
const {stripTypeScriptTypes}=require("node:module");
const path=require("node:path"),fs=require("node:fs"),vm=require("node:vm");
const code=stripTypeScriptTypes(fs.readFileSync(path.join(__dirname,"../../runtime/actions.ts"),"utf8"));
function fixture(change=()=>{}){
    const timeline=Array.from({length:7},()=>[[],[],[]]);
    const guard={wait:6,skip:2},jump={frame:3};
    const program=[guard,jump,"play"];
    timeline[0][2]=[{program}];
    timeline[2][2]=[{frame:0},"play"];
    timeline[3][2]=["silence"];
    change({timeline,program,guard,jump});
    const {opening,execute}=vm.runInNewContext(code+"\n;({opening,execute})",{movie:{timeline}});
    const run=(ops=program)=>{
        const out=[];
        execute({timeline,vars:new Map()},ops,x=>out.push(x));
        return out;
    };
    return {opening,run};
}
const loop=fixture();
assert.equal(loop.opening.stop,true);
assert.deepEqual(loop.run(),[]);
assert.deepEqual(loop.run(),[{frame:3},"play"]);
assert.deepEqual(loop.run(),[{frame:3},"play"]);
for(const change of [
    ({timeline})=>timeline[2][2]=[],
    ({timeline})=>timeline[1][2]=["stop"],
    ({timeline})=>timeline[2][2][0].frame=1,
    ({guard})=>guard.skip=1,
    ({program})=>program.push("stop"),
    ({jump})=>jump.frame=1,
    ({jump})=>jump.frame=7,
    ({guard})=>guard.wait=7
])assert.equal(fixture(change).opening,undefined);
const local=fixture(({timeline})=>timeline[2][2]=[]);
assert.deepEqual(local.run(),[{frame:3},"play"]);
assert.deepEqual(local.run([{wait:7,skip:2},"stop",{frame:1},"play"]),["play"]);
assert.deepEqual(local.run([{wait:6,skip:1},"stop"]),["stop"]);
console.log("PASS closed opening, local guard, invalid target and skip count");
