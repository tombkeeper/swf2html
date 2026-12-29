type FontData = {
    name:string,em:number,bold?:boolean,italic?:boolean,glyphs:number[][],
    codes:Record<number,number>,advances:number[],kerning?:Record<string,number>,
    ascent?:number,descent?:number,leading?:number
};
type StaticText = {matrix:Matrix,runs:{font:number,height:number,y:number,color:RGBA,positions:[number,number][]}[]};
type Field = {
    font:number|null,family:string|null,bounds:[number,number,number,number],initial:string,
    height:number,color:RGBA,variable:string,max:number|null,html:boolean,readOnly:boolean,
    border:boolean,multiline:boolean,password:boolean,wrap:boolean,embedded:boolean,auto:boolean,
    align:number,left:number,right:number,indent:number,leading:number
};
const glyphs=new WeakMap<number[],Path2D>();
const textPaths=new Map<number,{path:Path2D,ink:RGBA}[]>();
function glyphShape(data:number[]) {
    let path=glyphs.get(data);
    if (!path) {
        path=geometry({path:data,paint:[0,0,0,255],width:null},0);
        glyphs.set(data,path);
    }
    return path;
}
function staticPaths(id:number) {
    const saved=textPaths.get(id);
    if (saved) return saved;
    const text=movie.text![id];
    const paths=text.runs.flatMap(run=>{
        const font=movie.fonts![run.font];
        const scale=run.height/font.em;
        return run.positions.map(([index,x])=>{
            const path=new Path2D();
            const mat=new DOMMatrix(text.matrix).translate(x,run.y).scale(scale);
            path.addPath(glyphShape(font.glyphs[index]),mat);
            return {path,ink:run.color};
        });
    });
    textPaths.set(id,paths);
    return paths;
}

function familyName(s:string) {
    if (!s || s==="_sans") return 'Arial,"Microsoft YaHei",sans-serif';
    if (s==="_serif") return "serif";
    if (s==="_typewriter") return "monospace";
    return '"'+s.replace(/["\\\r\n]/g,"")+'",sans-serif';
}
// Read the text and common Flash formatting attributes without creating DOM
// elements from an untrusted document. Links, scripts and remote images are inert.
function plainText(html:string) {
    return html.replace(/<br\s*\/?>|<\/p\s*>/gi,"\n").replace(/<[^>]*>/g,"")
        .replace(/\n$/,"").replace(/&(lt|gt|amp|quot|apos|nbsp|#\d+|#x[\da-f]+);/gi,(_,key)=>{
            const named:Record<string,string>={lt:"<",gt:">",amp:"&",quot:'"',apos:"'",nbsp:"\u00a0"};
            if(key[0]!=="#") return named[key.toLowerCase()];
            const cp=Number(key.slice(1).replace(/^x/i,"0x"));
            return cp<=0x10ffff?String.fromCodePoint(cp):"\ufffd";
        });
}

type Box = {owner:Clip,key:string,field:Field,storeKey:string,value:string,hit:Path2D,
    masks:Path2D[],matrix:DOMMatrix,family:string,ink:string,size:number,order:number};
let fields:Box[]=[];
let editor:{box:Box,node:HTMLInputElement|HTMLTextAreaElement}|undefined;
function locateEditor(b:Box) {
    const rect=canvas.getBoundingClientRect();
    const transform=new DOMMatrix().translate(rect.x,rect.y).scale(rect.width/canvas.width,rect.height/canvas.height)
        .multiply(b.matrix).scale(20);
    editor!.node.style.transform=transform.toString();
}
function focusField(b:Box) {
    if (editor?.box.key===b.key) return;
    editor?.node.blur();
    const f=b.field;
    const input=f.multiline && !f.password ? document.createElement("textarea") : document.createElement("input");
    if (input instanceof HTMLInputElement && f.password) input.type="password";
    input.value=b.value;
    if (f.max!==null) input.maxLength=f.max;
    input.autocomplete="off";
    input.spellcheck=false;
    input.setAttribute("aria-label",f.variable||"文本输入");
    Object.assign(input.style,{
        position:"fixed",left:"0",top:"0",transformOrigin:"0 0",background:f.color[0]+f.color[1]+f.color[2]>380?"#122038":"white",zIndex:"1",
        color:b.ink,fontFamily:b.family,fontSize:b.size/20+"px",textAlign:["left","right","center","justify"][f.align],
        padding:"2px "+(2+f.right/20)+"px 2px "+(2+f.left/20)+"px",
        width:f.bounds[2]/20+"px",height:f.bounds[3]/20+"px",resize:"none",border:"1px solid #666"
    });
    editor={box:b,node:input};
    locateEditor(b);
    input.oninput=()=>{b.owner.vars.set(b.storeKey,input.value);vm?.change(b);draw()};
    input.onblur=()=>{editor=undefined;input.remove();draw()};
    input.onkeydown=e=>{if(e.key==="Escape" || (!f.multiline && e.key==="Enter")) input.blur()};
    document.body.append(input);
    input.focus();
    input.select();
}

function paintField(owner:Clip,key:string,f:Field,tint:Tint,masks:Path2D[]) {
    const storeKey=f.variable || "\0"+key;
    const html=f.html?f.initial:"";
    const value=owner.vars.has(storeKey) ? String(owner.vars.get(storeKey) ?? "") : (f.html?plainText(f.initial):f.initial);
    const raw=f.password?"*".repeat(Array.from(value).length):value;
    const text=raw.replace(/\r\n?/g,"\n").replace(/\n/g,f.multiline?"\n":"");
    const [x,y,w,h]=f.bounds;
    const font=f.font===null?undefined:movie.fonts?.[f.font];
    const attr=(key:string)=>html.match(new RegExp("\\b"+key+"\\s*=\\s*['\"]([^'\"]*)['\"]","i"))?.[1];
    const family=familyName(attr("face")||font?.name||f.family||"");
    const size=Math.max(1,(Number(attr("size"))*20)||f.height);
    const spacing=Number(attr("letterSpacing")||0)*20;
    const kerning=attr("kerning")!=="0";
    const scale=font?size/font.em:1;
    const useGlyphs=f.embedded && font?.glyphs.length;
    const style=(font?.italic||/<i>/i.test(html)?"italic ":"")+(font?.bold||/<b>/i.test(html)?"bold ":"");
    const hex=attr("color")?.match(/^#([0-9a-f]{6})$/i)?.[1];
    const ink=color(hex?[parseInt(hex.slice(0,2),16),parseInt(hex.slice(2,4),16),parseInt(hex.slice(4),16),f.color[3]]:f.color,tint);
    saved(()=>{
        ctx.translate(x,y);
        if (!f.readOnly) {
            const matrix=ctx.getTransform(), hit=new Path2D(), bounds=new Path2D();
            bounds.rect(0,0,w,h);
            hit.addPath(bounds,matrix);
            const box={owner,key,field:f,storeKey,value,hit,masks,matrix,family,ink,size,order:++drawOrder};
            fields.push(box);
            if (editor?.box.key===key) locateEditor(box);
        }
        ctx.font=style+size+"px "+family;
        ctx.textBaseline="alphabetic";
        const ascent=(useGlyphs && font?.ascent?font.ascent*scale:size*0.92);
        const lineHeight=Math.max(1,useGlyphs && font?.ascent ?
            (font.ascent+(font.descent||0)+(font.leading||0))*scale+f.leading : size*1.15+f.leading);
        const limit=w-f.left-f.right-80;
        const lines:{width:number,indent:number,chars:{s:string,index?:number,dx:number}[]}[]=[];
        for (const paragraph of text.split("\n")) {
            let line:typeof lines[number]={width:0,indent:f.indent,chars:[]};
            let previous=-1;
            for (const s of paragraph) {
                const cp=s.codePointAt(0)!;
                const index=useGlyphs ? font!.codes[cp] : undefined;
                const advance=index===undefined ? undefined : font!.advances[index];
                const width=(advance===undefined ? ctx.measureText(s).width : advance*scale)+spacing;
                let kern=kerning?(font?.kerning?.[previous+","+cp]||0)*scale:0;
                if (f.wrap && f.multiline && line.chars.length && line.width+kern+width>limit-line.indent) {
                    lines.push(line);
                    line={width:0,indent:0,chars:[]};
                    kern=0;
                }
                line.chars.push({s,index,dx:line.width+kern});
                line.width+=kern+width;
                previous=cp;
            }
            lines.push(line);
        }
        const height=f.auto?Math.max(h,lines.length*lineHeight+80):h;
        const width=f.auto && !f.wrap ? lines.reduce((v,l)=>Math.max(v,l.width+l.indent+80+f.left+f.right),w):w;
        if (f.border) {
            ctx.fillStyle=color([255,255,255,255],tint);
            ctx.fillRect(0,0,width,height);
            ctx.lineWidth=20;
            ctx.strokeStyle=color([0,0,0,255],tint);
            ctx.strokeRect(10,10,width-20,height-20);
        }
        ctx.beginPath();ctx.rect(0,0,width,height);ctx.clip();
        ctx.fillStyle=ink;
        let baseline=40+ascent;
        for (const line of lines) {
            const space=width-80-f.left-f.right-line.indent-line.width;
            const start=40+f.left+line.indent+(f.align===1?space:f.align===2?space/2:0);
            for (const c of line.chars) {
                if (c.index!==undefined && font!.glyphs[c.index]) {
                    saved(()=>{
                        ctx.translate(start+c.dx,baseline);
                        ctx.scale(scale,scale);
                        ctx.fill(glyphShape(font!.glyphs[c.index]),"evenodd");
                    });
                } else ctx.fillText(c.s,start+c.dx,baseline);
            }
            baseline+=lineHeight;
            if (baseline-ascent>height) break;
        }
    });
}
