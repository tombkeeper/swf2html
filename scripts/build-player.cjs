const fs = require("node:fs");
const path = require("node:path");
const {stripTypeScriptTypes} = require("node:module");
const {minify} = require("terser");
const english = require("../runtime/en.json");
const read = file => fs.readFileSync(path.join(__dirname, "../runtime", file), "utf8");

function player(as3, compressed) {
    const source = read("player.ts")
        .replace("// @include avm2.ts", as3 ? "// @include avm2.ts" : "")
        .replace(/^\/\/ @include (\w+\.ts)\s*$/gm, (_,file) => {
            if (file === "scene.ts") return read(compressed ? "unpack.ts" : file).trimEnd();
            return read(file) + "\n";
        });
    const js = stripTypeScriptTypes("(" + (compressed ? "async " : "") + "() => {\n" + source + "})();\n");
    // Pair only the player's own literals. Movie text is added later.
    const messages = /"([^"\r\n]*\p{Script=Han}[^"\r\n]*)"/gu;
    if (/\p{Script=Han}/u.test(js.replace(messages, ""))) throw Error("Untranslated player text");
    return js.replace(messages, (literal, text) => {
        if (typeof english[text] !== "string") throw Error("Missing player translation: " + text);
        const en = JSON.stringify(english[text]).replaceAll("<", "\\u003c");
        return "ui(" + literal + "," + en + ")";
    });
}

async function build() {
    for (const as3 of [false, true]) {
        const base = path.join(process.env.OUT_DIR, as3 ? "player-as3" : "player");
        fs.writeFileSync(base + ".js", player(as3, false));
        // Mangle local names only. Property names form the scene and DOM contracts.
        const {code} = await minify(player(as3, true), {
            ecma: 2022, mangle: true, compress: true,
            format: {comments: false, inline_script: true}
        });
        if (!code || /<\/script/i.test(code)) throw Error("Invalid inline player");
        fs.writeFileSync(base + ".min.js", code);
    }
}
build().catch(error => { console.error(error); process.exitCode = 1; });
