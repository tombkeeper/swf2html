// Reproduce the first Adobe comparison without replacing the example.
const fs=require("node:fs");
const path=require("node:path");
const {execFileSync}=require("node:child_process");

async function withSameDepth(run) {
    const settings=".build/local-tools.json";
    const python=process.env.PYTHON ||
        (fs.existsSync(settings) && JSON.parse(fs.readFileSync(settings,"utf8").trim()).PYTHON) || "python";
    fs.mkdirSync(".build",{recursive:true});
    const dir=fs.mkdtempSync(".build/lighthouse-");
    const name=path.join(dir,"same-depth");
    try {
        execFileSync(python,["-B",path.join(__dirname,"as3_fixture.py"),"--same-depth",dir]);
        execFileSync(path.resolve("bin/swf2html.exe"),["--lang=zh","-q",name+".swf"]);
        return await run(name);
    } finally {
        fs.rmSync(name+".html",{force:true});
        fs.rmSync(name+".swf",{force:true});
        fs.rmdirSync(dir);
    }
}

module.exports={withSameDepth};
