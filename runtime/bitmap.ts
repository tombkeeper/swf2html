type BitmapFill = {bitmap:number, matrix:Matrix, repeat:boolean, smooth:boolean};
const images=new Map<number,HTMLImageElement>();
const tinted=new Map<number,{key:string,layer:HTMLCanvasElement}>();

async function loadImages() {
    await Promise.all(Object.entries(movie.images || {}).map(async ([key,encoded])=>{
        const img=new Image();
        img.src="data:image/png;base64,"+encoded;
        try {
            await img.decode();
            images.set(Number(key),img);
        } catch(e) {fault("位图 "+key,e)}
    }));
}

// Source pixels are straight RGBA. Cache the latest transform per image, not
// one canvas per frame of a long color tween.
function bitmap(id:number,tint:Tint) {
    const img=images.get(id);
    if (!img) throw new Error("Missing bitmap "+id);
    if (tint===unit || tint.every((n,i)=>n===unit[i])) return img;
    const key=tint.join(",");
    const previous=tinted.get(id);
    if (previous?.key===key) return previous.layer;
    const layer=previous?.layer ?? document.createElement("canvas");
    layer.width=img.width;
    layer.height=img.height;
    const local=layer.getContext("2d",{willReadFrequently:true})!;
    local.drawImage(img,0,0);
    const pixels=local.getImageData(0,0,img.width,img.height);
    const data=pixels.data;
    for (let i=0;i<data.length;i+=4) {
        for(let c=0;c<4;c++) data[i+c]=data[i+c]*tint[c]/256+tint[c+4];
    }
    local.putImageData(pixels,0,0);
    tinted.set(id,{key,layer});
    return layer;
}

function bitmapPaint(fill:BitmapFill, target:Paint|undefined, tint:Tint, t:number) {
    // Flash Player 32 paints unresolved bitmap fills solid red, including ID 0xffff.
    // Test the decoded dictionary so valid images always retain their own pixels.
    if (!images.has(fill.bitmap)) return color([255,0,0,255],tint);
    const dest=target && !Array.isArray(target) && "bitmap" in target ? target : fill;
    const pattern=ctx.createPattern(bitmap(fill.bitmap,tint),fill.repeat?"repeat":"no-repeat")!;
    pattern.setTransform(new DOMMatrix(fill.matrix.map((v,i)=>v+(dest.matrix[i]-v)*t)));
    ctx.imageSmoothingEnabled=fill.smooth;
    return pattern;
}
