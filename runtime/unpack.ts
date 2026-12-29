// Finish loading the scene before creating the audio context or starting the clock.
function loadError(text:string) {
    const notice=document.getElementById("notice")!;
    notice.textContent=text;
    notice.hidden=false;
}
if (typeof DecompressionStream !== "function") {
    loadError("浏览器不支持 Gzip 解压。请更新浏览器，或用 --no-compress 重新转换。");
    return;
}
function decodeScene(text:string) {
    if (Uint8Array.fromBase64) return Uint8Array.fromBase64(text);
    const raw=atob(text), bytes=new Uint8Array(raw.length);
    for (let i=0; i<raw.length; ++i) bytes[i]=raw.charCodeAt(i);
    return bytes;
}
let movie:Scene;
try {
    const bytes=decodeScene(document.getElementById("movie")!.textContent!);
    const stream=new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
    movie=await new Response(stream).json();
} catch (error) {
    console.error(error);
    loadError("无法解压或读取动画数据。请重新转换文件。");
    return;
}
