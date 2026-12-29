// Check the embedded scene independently of the browser's decompression code.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const {gunzipSync} = require("node:zlib");

function sceneJson(html) {
    const match = /<script type="application\/(json|gzip)" id="movie">(.+?)<\/script>/s.exec(html);
    assert.ok(match, "Missing movie data");
    return match[1] === "json" ? match[2] : gunzipSync(Buffer.from(match[2], "base64")).toString("utf8");
}
function readScene(file) {
    return JSON.parse(sceneJson(fs.readFileSync(file, "utf8")));
}
module.exports = {sceneJson, readScene};

if (require.main === module) {
    const [packed, plain] = process.argv.slice(2).map(file => fs.readFileSync(file, "utf8"));
    assert.match(packed, /type="application\/gzip" id="movie"/);
    assert.match(plain, /type="application\/json" id="movie"/);
    assert.doesNotMatch(plain, /DecompressionStream/);
    assert.ok(sceneJson(packed) === sceneJson(plain), "Scene bytes changed");
    const size = html => Buffer.byteLength(html.split("<script>")[1].split("</script>")[0]);
    assert.ok(size(packed) < size(plain), "Player was not minified");
    assert.ok(Buffer.byteLength(packed) < Buffer.byteLength(plain), "Expected a smaller example");
    console.log("PASS identical scene data and smaller player", process.argv[2]);
}
