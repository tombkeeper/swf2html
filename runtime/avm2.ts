// The data model intentionally has no path from a movie value to a host JS
// object. Calls go through method descriptors or the explicit Flash API below.
type AS3Trait = {name:string,slot?:number,type?:string,value?:unknown,method?:number,get?:number,set?:number,class?:string};
type AS3Class = {name:string,base:string,init:number,staticInit:number,traits:AS3Trait[],statics:AS3Trait[]};
type AS3Module = {classes:AS3Class[],scripts:{init:number,traits:AS3Trait[]}[],
    methods:{code:[string,...unknown[]][],defaults:unknown[],locals:number,error?:[string,string]}[]};
type AS3Data = {modules:AS3Module[],links:Record<number,string>,names:Record<number,Record<string,string>>};

function createAVM2(data:AS3Data) {
    type Value = Scalar|Obj|Method;
    type ClassInfo = {module:AS3Module,def:AS3Class,object:Obj,ready:boolean};
    type Method = {module:AS3Module,id:number,self:Obj,home?:ClassInfo,scope?:Obj[]};
    type Ink = {path:Path2D,fill:string};
    class Obj {
        props=new Map<string,Value>();
        slots=new Map<number,string>();
        getters=new Map<string,Method>();
        setters=new Map<string,Method>();
        events=new Map<string,Method[]>();
        frames=new Map<number,Method>();
        children=new Map<string,Obj>();
        extra:Obj[]=[];
        ink:Ink[]=[];
        fill="#000";
        parent?:Obj;
        clip?:Clip;
        owner?:Clip;
        fieldKey?:string;
        placement?:Matrix;
        previous=-1;
        mounted=false;
        type:string;
        symbol:number;
        constructor(type:string,symbol=0) { this.type=type;this.symbol=symbol }
    }
    const global=new Obj("global"),stage=new Obj("Stage"),doc=new Obj("MovieClip");
    const classes=new Map<string,ClassInfo>(),nodes=new WeakMap<Clip,Obj>();
    const placements=new Map<string,Obj>();
    const pending=new Map<Clip,number>();
    const errors=new Set<string>();
    const builtin=new Map<string,Obj>();
    const aliases=new Map<string,Obj>();
    const hitList:{obj:Obj,path:Path2D,masks:Path2D[]}[]=[];
    const short=(s:string)=>s.slice(s.lastIndexOf(".")+1);
    const string=(v:Value)=>v instanceof Obj?"[object "+short(v.type)+"]":String(v);
    const object=(v:Value)=>{if (!(v instanceof Obj)) throw Error("需要对象，收到 "+string(v));return v};
    const method=(v:Value)=>{if (!v || typeof v!=="object" || v instanceof Obj) throw Error("需要方法");return v};
    const literal=(v:unknown):Scalar=>v && typeof v==="object"?("nan" in v?NaN:undefined):v as Scalar;
    const int=(v:Value)=>Number(v)|0;
    const finite=(v:Value,d=0)=>Number.isFinite(Number(v))?Number(v):d;
    let budget=0,depth=0,initialized=false,busy=false,active=false,disabled=false;
    function report(err:unknown) {
        const msg=String(err);
        if (!errors.has(msg) && errors.size<16) {
            errors.add(msg);
            fault("AS3",msg);
            message("部分 AS3 行为未执行 · "+msg);
        }
    }
    function safe(f:()=>void) {
        try { f() } catch(e) {report(e)}
    }
    function charge(n=1) {
        if ((budget-=n)<0) {disabled=true;throw Error("AS3 执行步数超限")}
    }
    function nativeClass(name:string) {
        let obj=builtin.get(name);
        if(!obj) {
            obj=new Obj("Class");
            obj.props.set("className",name);
            builtin.set(name,obj);
        }
        return obj;
    }
    function resolve(name:string) {
        return classes.get(name)?.object ?? aliases.get(name) ?? nativeClass(name);
    }
    function define(o:Obj,traits:AS3Trait[],module:AS3Module,home?:ClassInfo) {
        for(const t of traits) {
            const bind=(id:number):Method=>({module,id,self:o,home});
            if (t.slot!==undefined) {
                o.slots.set(t.slot||o.slots.size+1,t.name);
                if (!o.props.has(t.name)) o.props.set(t.name,t.class?resolve(t.class):literal(t.value));
            }
            if (t.method!==undefined) o.props.set(t.name,bind(t.method));
            if (t.get!==undefined) o.getters.set(t.name,bind(t.get));
            if (t.set!==undefined) o.setters.set(t.name,bind(t.set));
        }
    }
    function initializeClass(info:ClassInfo) {
        if(info.ready) return;
        info.ready=true;
        const base=classes.get(info.def.base);
        if(base) initializeClass(base);
        invoke({module:info.module,id:info.def.staticInit,self:info.object,home:info},[]);
    }
    function prepare(o:Obj,name:string) {
        o.type=name;
        const list:ClassInfo[]=[];
        for(let c=classes.get(name);c;c=classes.get(c.def.base)) {
            if(list.length>=32 || list.includes(c)) throw Error("AS3 类继承链无效");
            list.push(c);
        }
        for(const info of list.reverse()) define(o,info.def.traits,info.module,info);
    }
    function construct(o:Obj,args:Value[]=[],info=classes.get(o.type)) {
        if(!info) return;
        initializeClass(info);
        invoke({module:info.module,id:info.def.init,self:o,home:info},args);
    }
    function boot() {
        initialized=true;
        doc.parent=stage;
        doc.clip=root;
        nodes.set(root,doc);
        for(const module of data.modules) for(const def of module.classes) {
            const o=new Obj("Class");
            o.props.set("className",def.name);
            classes.set(def.name,{module,def,object:o,ready:false});
            aliases.set(short(def.name),o);
        }
        for(const info of classes.values()) define(info.object,info.def.statics,info.module,info);
        for(const module of data.modules) for(const s of module.scripts) define(global,s.traits,module);
        for(const module of data.modules) for(const s of module.scripts) safe(()=>invoke({module,id:s.init,self:global},[]));
        prepare(doc,data.links[0]||"MovieClip");
    }
    const events=new Map(Object.entries({
        CLICK:"click",MOUSE_DOWN:"mouseDown",MOUSE_UP:"mouseUp",MOUSE_MOVE:"mouseMove",
        MOUSE_OVER:"mouseOver",MOUSE_OUT:"mouseOut",ROLL_OVER:"rollOver",ROLL_OUT:"rollOut",
        ENTER_FRAME:"enterFrame",EXIT_FRAME:"exitFrame",ADDED_TO_STAGE:"addedToStage",
        REMOVED_FROM_STAGE:"removedFromStage",KEY_DOWN:"keyDown",KEY_UP:"keyUp",CHANGE:"change",
        COMPLETE:"complete",RESIZE:"resize"
    }));
    const keys=new Map(Object.entries({ENTER:13,SPACE:32,ESCAPE:27,LEFT:37,UP:38,RIGHT:39,DOWN:40}));
    function read(obj:Value,name:string):Value {
        if (typeof obj==="string") return name==="length"?obj.length:obj[Number(name)];
        const o=object(obj);
        const getter=o.getters.get(name);
        if (getter) return invoke(getter,[]);
        if (o.type==="Class") {
            const n=short(String(o.props.get("className")));
            if (n.endsWith("Event") && events.has(name)) return events.get(name);
            if (n==="Keyboard") return keys.get(name);
            if (n==="Math" && name==="PI") return Math.PI;
        }
        if (name==="text" && o.owner && o.fieldKey) {
            return o.owner.vars.get(o.fieldKey)??movie.fields![o.symbol].initial;
        }
        if (o.props.has(name)) return o.props.get(name);
        if (o===global) {
            if (name==="undefined") return undefined;
            if (name==="NaN") return NaN;
            if (name==="Infinity") return Infinity;
            return resolve(name);
        }
        const m=o.placement;
        switch(name) {
            case "stage":return stage;
            case "root":return doc;
            case "parent":return o.parent;
            case "graphics":return o;
            case "currentFrame":return (o.clip?.frame??0)+1;
            case "totalFrames":case "framesLoaded":return o.clip?.timeline.length??1;
            case "isPlaying":return o.clip?.playing??false;
            case "numChildren":return o.children.size+o.extra.length;
            case "stageWidth":return movie.width;
            case "stageHeight":return movie.height;
            case "x":return m?m[4]/20:0;
            case "y":return m?m[5]/20:0;
            case "scaleX":return m?Math.hypot(m[0],m[1]):1;
            case "scaleY":return m?Math.hypot(m[2],m[3]):1;
            case "rotation":return m?Math.atan2(m[1],m[0])*180/Math.PI:0;
            case "alpha":return 1;
            case "visible":case "mouseEnabled":return true;
            case "text":case "name":return "";
        }
    }
    function write(o:Obj,name:string,value:Value) {
        if(o===global && o.props.get(name)===value) return;
        const setter=o.setters.get(name);
        if(setter) {invoke(setter,[value]);return}
        if(name==="text" && o.owner && o.fieldKey) o.owner.vars.set(o.fieldKey,string(value));
        else o.props.set(name,value);
    }
    function isType(v:Value,t:string):boolean {
        if(v==null) return false;
        if(t==="*"||t==="Object")return true;
        if(t==="String")return typeof v==="string";
        if(t==="Boolean")return typeof v==="boolean";
        if(["int","uint","Number"].includes(t))return typeof v==="number";
        if(!(v instanceof Obj))return false;
        for(let n=v.type,i=0;n && i<32;i++) {
            if(short(n)===short(t))return true;
            if(v.clip && ["MovieClip","Sprite","DisplayObject","DisplayObjectContainer"].includes(short(t)))return true;
            n=classes.get(n)?.def.base||"";
        }
        return false;
    }
    function cast(t:string,v:Value):Value {
        switch(t) {
            case "int":return int(v);
            case "uint":return int(v)>>>0;
            case "Number":return Number(v);
            case "String":return string(v);
            case "Boolean":return !!v;
            default:return v;
        }
    }

    const math=new Map<string,(...args:number[])=>number>(Object.entries({
        abs:Math.abs,round:Math.round,min:Math.min,max:Math.max,floor:Math.floor,ceil:Math.ceil,
        sin:Math.sin,cos:Math.cos,tan:Math.tan,atan2:Math.atan2,sqrt:Math.sqrt,pow:Math.pow,random:Math.random
    }));
    function make(name:string,args:Value[]) {
        const o=new Obj(name);
        prepare(o,name);
        if(name.endsWith("Event")) {o.props.set("type",args[0]);o.props.set("bubbles",!!args[1])}
        else if(!classes.has(name) && !["Sprite","MovieClip","Shape","TextField","Object","Array","Point"].includes(short(name))) {
            throw Error("不支持构造 "+name);
        }
        construct(o,args);
        return o;
    }
    function transport(c:Clip,name:string,value:Value) {
        if (name==="play" || name==="stop") {c.playing=name==="play";return}
        c.playing=name==="gotoAndPlay";
        let target=name==="nextFrame"?c.frame+1:name==="prevFrame"?c.frame-1:Number(value)-1;
        if(!Number.isFinite(target)) {
            const labels=movie.labels?.[c.id];
            if(!labels || !Object.hasOwn(labels,string(value)))throw Error("未定义帧标签 "+string(value));
            target=labels[string(value)];
        }
        pending.set(c,Math.max(0,Math.min(c.timeline.length-1,Math.trunc(target))));
    }
    function call(receiver:Value,name:string,args:Value[]):Value {
        const a=args[0],b=args[1],s=string(a);
        if(typeof receiver==="string") {
            if(name==="toUpperCase")return receiver.toUpperCase();
            if(name==="toLowerCase")return receiver.toLowerCase();
            if(name==="charAt")return receiver.charAt(int(a));
            if(name==="substr")return receiver.substr(int(a),b===undefined?undefined:int(b));
        }
        if(name==="toString")return string(receiver);
        const o=object(receiver);
        const prop=o.props.get(name);
        if (prop && typeof prop==="object" && !(prop instanceof Obj)) return invoke(prop,args);
        if(o.type==="Class"){
            const type=short(String(o.props.get("className")));
            if(type==="Math" && math.has(name))return math.get(name)!(...args.map(Number));
            if(type==="Font" && name==="registerFont")return; // fonts are already in the scene
            if(type==="SoundMixer" && name==="stopAll"){silence();return}
        }
        if(classes.has(name)||aliases.has(name)||["int","uint","String","Number","Boolean","MovieClip","Sprite","TextField"].includes(short(name)))return cast(name,a);
        switch(name) {
            case "trace":console.log(...args.map(string));return;
            case "play":case "stop":case "nextFrame":case "prevFrame":case "gotoAndPlay":case "gotoAndStop":
                if(o.clip) transport(o.clip,name,a);
                return;
            case "addFrameScript":
                for(let i=0;i<args.length;i+=2) {
                    const index=int(args[i]);
                    if (args[i+1]==null) o.frames.delete(index);
                    else o.frames.set(index,method(args[i+1]));
                }
                return;
            case "addEventListener":case "removeEventListener":{
                if(args[2]) throw Error("尚未实现捕获阶段");
                const list=o.events.get(s)||[],fn=method(b);
                const i=list.findIndex(f=>f.id===fn.id && f.self===fn.self && f.module===fn.module);
                if(name==="addEventListener" && i===-1) list.push(fn);
                if(name==="removeEventListener" && i!==-1) list.splice(i,1);
                o.events.set(s,list);
                return;
            }
            case "hasEventListener":return !!o.events.get(s)?.length;
            case "dispatchEvent":dispatch(o,string(read(a,"type")),object(a),!!read(a,"bubbles"));return true;
            case "stopPropagation":case "stopImmediatePropagation":o.props.set("stopped",true);o.props.set("immediate",name==="stopImmediatePropagation");return;
            case "getChildByName":return [...o.children.values(),...o.extra].find(v=>read(v,"name")===s)??null;
            case "getChildAt":return [...o.children.values(),...o.extra][int(a)];
            case "addChild":case "removeChild":{
                const child=object(a);
                for(let p:Obj|undefined=o;p;p=p.parent) if(p===child) throw Error("不能循环添加显示对象");
                if(child.parent)child.parent.extra=child.parent.extra.filter(x=>x!==child);
                if(name==="addChild"){
                    if(o.extra.length>=1024)throw Error("显示对象过多");
                    child.parent=o;
                    o.extra.push(child);
                    dispatch(child,"addedToStage");
                } else {
                    child.parent=undefined;
                    dispatch(child,"removedFromStage");
                }
                return child;
            }
            case "appendText":write(o,"text",string(read(o,"text"))+s);return;
            case "beginFill":{
                const n=int(a);
                o.fill="rgba("+[(n>>16)&255,(n>>8)&255,n&255,finite(b,1)].join(",")+")";return;
            }
            case "endFill":return;
            case "clear":o.ink=[];return;
            case "drawRect":case "drawCircle":case "drawRoundRect":{
                if(o.ink.length>=4096)throw Error("绘制命令过多");
                const path=new Path2D(),[x,y,w,h,r]=args.map(Number);
                if(name==="drawCircle")path.arc(x,y,Math.abs(w),0,Math.PI*2);
                else if(name==="drawRoundRect")path.roundRect(x,y,w,h,Math.abs(r)/2);
                else path.rect(x,y,w,h);
                o.ink.push({path,fill:o.fill});return;
            }
        }
        throw Error("不支持调用 "+o.type+"."+name);
    }
    function invoke(fn:Method,args:Value[]):Value {
        if(disabled)return;
        if(depth>=40)throw Error("AS3 调用深度超限");
        depth++;
        try {return interpret(fn,args)} finally {depth--}
    }
    function interpret(fn:Method,args:Value[]):Value {
        const {module,self,home}=fn,m=module.methods[fn.id];
        if(!m)throw Error("方法不存在");
        if(m.error)throw Error(ui(...m.error));
        const locals:Value[]=Array(m.locals),stack:Value[]=[],scope:Obj[]=fn.scope?.slice()||[];
        locals[0]=self;
        m.defaults.forEach((d,i)=>locals[i+1]=i<args.length?args[i]:literal(d));
        function push(v:Value) {
            if (stack.length>=4096 || (typeof v==="string" && v.length>262144)) throw Error("AS3 操作数超限");
            stack.push(v);
        }
        function pop() {
            if (!stack.length)throw Error("AS3 操作数不足");
            return stack.pop();
        }
        function take(n:number) {
            if(n>stack.length || n>4096)throw Error("AS3 参数不足");
            return stack.splice(stack.length-n,n);
        }
        function find(name:string) {
            for(let i=scope.length-1;i>=0;i--) {
                const o=scope[i];
                if(o.props.has(name)||o.getters.has(name)||o.setters.has(name))return o;
            }
            if(self.props.has(name)||self.getters.has(name)||self.setters.has(name))return self;
            if (global.props.has(name)||aliases.has(name)||classes.has(name)||name.includes(".")||
                /^(undefined|NaN|Infinity|Math|String|Boolean|Number|Object|int|uint|trace|[A-Z]\w*)$/.test(name))return global;
            return self;
        }
        for(let pc=0;pc<m.code.length;) {
            charge();
            const row=m.code[pc++],op=row[0],x=row[1] as number,name=row[1] as string,n=row[2] as number;
            switch(op) {
                case "literal":push(row[1] as Scalar);break;
                case "number":push(name==="inf"?Infinity:name==="-inf"?-Infinity:NaN);break;
                case "PushNaN":push(NaN);break;
                case "PushUndefined":push(undefined);break;
                case "GetLocal":push(locals[x]);break;
                case "SetLocal":locals[x]=pop();break;
                case "Kill":locals[x]=undefined;break;
                case "IncLocal":locals[x]=Number(locals[x])+1;break;
                case "DecLocal":locals[x]=Number(locals[x])-1;break;
                case "IncLocalI":locals[x]=(int(locals[x])+1)|0;break;
                case "DecLocalI":locals[x]=(int(locals[x])-1)|0;break;
                case "Pop":pop();break;
                case "Dup":push(stack.at(-1));break;
                case "Swap":{const b=pop(),a=pop();push(b);push(a);break}
                case "PushScope":scope.push(object(pop()));break;
                case "PopScope":scope.pop();break;
                case "scope":push(scope[x]??global);break;
                case "GetOuterScope":push(fn.scope?.[x]??global);break;
                case "GetGlobalScope":push(global);break;
                case "NewActivation":push(new Obj("activation"));break;
                case "class":{
                    pop();
                    const info=classes.get(name)!;
                    initializeClass(info);
                    push(info.object);break;
                }
                case "function":push({module,id:x,self,home,scope:scope.slice()});break;
                case "FindPropStrict":case "FindProperty":case "FindDef":push(find(name));break;
                case "GetLex":push(read(find(name),name));break;
                case "GetSuper":case "GetProperty":{const key=name||string(pop());push(read(pop(),key));break}
                case "SetSuper":case "SetProperty":case "InitProperty":{
                    const v=pop(),key=name||string(pop());write(object(pop()),key,v);break;
                }
                case "GetSlot":case "GetGlobalSlot":{
                    const o=op==="GetSlot"?object(pop()):global;push(read(o,o.slots.get(x)??"#"+x));break;
                }
                case "SetSlot":case "SetGlobalSlot":{
                    const v=pop(),o=op==="SetSlot"?object(pop()):global;write(o,o.slots.get(x)??"#"+x,v);break;
                }
                case "DeleteProperty":{const key=name||string(pop());push(object(pop()).props.delete(key));break}
                case "CallProperty":case "CallPropLex":case "CallPropVoid":case "CallSuper":case "CallSuperVoid":{
                    const a=take(n),key=name||string(pop()),o=pop();
                    const base=op.startsWith("CallSuper") && home?classes.get(home.def.base):undefined;
                    const inherited=base?.def.traits.find(t=>t.name===key)?.method;
                    const value=base && inherited!==undefined?invoke({module:base.module,id:inherited,self:object(o),home:base},a):call(o,key,a);
                    if(!op.endsWith("Void")) push(value);
                    break;
                }
                case "ConstructSuper":{
                    const a=take(x),o=object(pop()),base=home && classes.get(home.def.base);
                    if(base) construct(o,a,base);
                    break;
                }
                case "ConstructProp":{
                    const a=take(n),key=name||string(pop());pop();push(make(key,a));break;
                }
                case "Construct":{
                    const a=take(x);push(make(string(read(pop(),"className")),a));break;
                }
                case "static":{const a=take(n);push(invoke({module,id:x,self:object(pop()),home},a));break}
                case "Call":{const a=take(x);pop();push(invoke(method(pop()),a));break}
                case "NewArray":case "NewObject":{
                    const array=op==="NewArray",obj=new Obj(array?"Array":"Object"),a=take(array?x:x*2);
                    if (array) {a.forEach((v,i)=>obj.props.set(String(i),v));obj.props.set("length",a.length)}
                    else for(let i=0;i<a.length;i+=2)obj.props.set(string(a[i]),a[i+1]);
                    push(obj);break;
                }
                case "ReturnVoid":return;
                case "ReturnValue":return pop();
                case "Throw":throw Error(string(pop()));
                case "Jump":pc=x;break;
                case "IfTrue":if(pop())pc=x;break;
                case "IfFalse":if(!pop())pc=x;break;
                case "switch":{const index=int(pop());pc=index>=0&&index+2<row.length?row[index+2] as number:x;break}
                case "Coerce":if(["int","uint","Number","Boolean"].includes(name))push(cast(name,pop()));break;
                case "CoerceA":case "CoerceO":case "ConvertO":break;
                case "CoerceB":case "ConvertB":push(!!pop());break;
                case "CoerceD":case "ConvertD":push(Number(pop()));break;
                case "CoerceI":case "ConvertI":push(int(pop()));break;
                case "CoerceU":case "ConvertU":push(int(pop())>>>0);break;
                case "CoerceS":{const v=pop();push(v==null?null:string(v));break}
                case "ConvertS":push(string(pop()));break;
                case "TypeOf":push(typeof pop());break;
                case "AsType":case "IsType":case "AsTypeLate":case "IsTypeLate":case "InstanceOf":{
                    const type=name||string(read(pop(),"className")),v=pop(),match=isType(v,type);
                    push(op.startsWith("As")?match?v:null:match);break;
                }
                case "Not":push(!pop());break;
                case "BitNot":push(~int(pop()));break;
                case "Negate":push(-Number(pop()));break;
                case "NegateI":push(-int(pop())|0);break;
                case "Increment":push(Number(pop())+1);break;
                case "Decrement":push(Number(pop())-1);break;
                case "IncrementI":push((int(pop())+1)|0);break;
                case "DecrementI":push((int(pop())-1)|0);break;
                default:{
                    const b=pop(),a=pop(),l=Number(a),r=Number(b);
                    const strings=typeof a==="string" && typeof b==="string";
                    const lt=strings?a<b:l<r,le=strings?a<=b:l<=r,gt=strings?a>b:l>r,ge=strings?a>=b:l>=r;
                    switch(op) {
                        case "Add":push(typeof a==="string"||typeof b==="string"?string(a)+string(b):l+r);break;
                        case "Subtract":push(l-r);break;
                        case "Multiply":push(l*r);break;
                        case "AddI":push((l+r)|0);break;
                        case "SubtractI":push((l-r)|0);break;
                        case "MultiplyI":push(Math.imul(l,r));break;
                        case "Divide":push(l/r);break;
                        case "Modulo":push(l%r);break;
                        case "BitAnd":push(l&r);break;
                        case "BitOr":push(l|r);break;
                        case "BitXor":push(l^r);break;
                        case "LShift":push(l<<r);break;
                        case "RShift":push(l>>r);break;
                        case "URShift":push(l>>>r);break;
                        case "Equals":push(a==b);break;
                        case "StrictEquals":push(a===b);break;
                        case "LessThan":push(lt);break;
                        case "LessEquals":push(le);break;
                        case "GreaterThan":push(gt);break;
                        case "GreaterEquals":push(ge);break;
                        case "IfEq":if(a==b)pc=x;break;
                        case "IfNe":if(a!=b)pc=x;break;
                        case "IfStrictEq":if(a===b)pc=x;break;
                        case "IfStrictNe":if(a!==b)pc=x;break;
                        case "IfLt":if(lt)pc=x;break;
                        case "IfLe":if(le)pc=x;break;
                        case "IfGt":if(gt)pc=x;break;
                        case "IfGe":if(ge)pc=x;break;
                        case "IfNlt":if(!lt)pc=x;break;
                        case "IfNle":if(!le)pc=x;break;
                        case "IfNgt":if(!gt)pc=x;break;
                        case "IfNge":if(!ge)pc=x;break;
                        default:throw Error("未实现 "+op);
                    }
                }
            }
        }
    }

    function dispatch(o:Obj,type:string,e=new Obj("Event"),bubble=false){
        e.props.set("type",type);
        e.props.set("target",o);
        for(let p:Obj|undefined=o;p;p=p.parent){
            e.props.set("currentTarget",p);
            for(const fn of [...p.events.get(type)??[]]) {
                if(p.events.get(type)?.includes(fn)) safe(()=>invoke(fn,[e]));
                if(e.props.get("immediate"))break;
            }
            if(!bubble || e.props.get("stopped"))break;
        }
    }
    function walk(o:Obj,f:(o:Obj)=>void,level=0) {
        if(level>64)throw Error("AS3 显示树过深");
        f(o);
        for(const child of o.children.values()) walk(child,f,level+1);
        for(const child of o.extra) walk(child,f,level+1);
    }
    function bind(o:Obj) {
        const c=o.clip;
        if(!c)return;
        const current=new Map<string,Obj>();
        for (const [z,id,m,,,,born] of c.lists[c.frame]) {
            const key=slot(z,id,born),child=c.children.get(key);
            let node=o.children.get(key);
            if(!node || node.clip!==child){
                node=new Obj("Object",id);
                const kind=child?"MovieClip":movie.fields?.[id]?"TextField":movie.buttons[id]?"SimpleButton":"Shape";
                node.clip=child;
                node.parent=o;
                node.owner=c;
                if(child)nodes.set(child,node);
                prepare(node,data.links[id]||kind);
                const name=data.names[c.id]?.[key];
                if(name) {node.props.set("name",name);o.props.set(name,node)}
                if(movie.fields?.[id])node.fieldKey=movie.fields[id].variable||"\0"+c.name+"/"+key;
            }
            node.placement=m;
            current.set(key,node);
            placements.set(c.name+"/"+key,node);
            bind(node);
        }
        for(const [k,old] of o.children) if(current.get(k)!==old){
            walk(old,item=>dispatch(item,"removedFromStage"));
            const name=String(old.props.get("name"));
            if(o.props.get(name)===old)o.props.delete(name);
            old.parent=undefined;
        }
        o.children=current;
    }
    function frames() {
        placements.clear();
        bind(doc);
        const fresh:Obj[]=[],actions:Method[]=[];
        walk(doc,o=>{if(!o.mounted){o.mounted=true;fresh.push(o)}});
        for (const o of fresh.reverse())safe(()=>construct(o));
        for (const o of fresh) dispatch(o,"addedToStage");
        walk(doc,o=>{
            if(o.clip && o.previous!==o.clip.frame) {
                o.previous=o.clip.frame;
                const action=o.frames.get(o.previous);
                if(action)actions.push(action);
            }
        });
        for(const fn of actions)safe(()=>invoke(fn,[]));
    }
    function broadcast(type:string) {
        const list:Obj[]=[stage];
        walk(doc,o=>{if(o.events.get(type)?.length)list.push(o)});
        for(const o of list)dispatch(o,type);
    }
    function sync(step=false,event?:()=>void) {
        if(busy||disabled)return;
        busy=true;
        budget=50000;
        try {
            if(!initialized)boot();
            if(event)event();
            if(step)broadcast("enterFrame");
            frames();
            for(let i=0;pending.size;i++) {
                if(i>=64){disabled=true;throw Error("AS3 跳帧循环已暂停")}
                const batch=[...pending];
                pending.clear();
                for(const [c,target] of batch) {
                    if(target===c.frame)continue;
                    c.frame=target;c.dirty=true;c.muted=-1;
                    run(c,[],clock(),true);
                }
                reconcile(root,clock(),false);
                frames();
            }
            if(step)broadcast("exitFrame");
            const listening=(o:Obj)=>!!(o.events.get("enterFrame")?.length||o.events.get("exitFrame")?.length);
            active=listening(stage);
            walk(doc,o=>{if(listening(o))active=true});
        } catch(e) {report(e)} finally {busy=false}
    }
    function update(f:()=>void) {
        if(!started || disabled)return;
        if(!live(root))next=clock()+period;
        sync(false,f);
        draw();syncTree(root);schedule();
    }
    function transform(o:Obj,m:Matrix):Matrix {
        const props=o.props;
        const r=finite(props.get("rotation"))*Math.PI/180;
        if(props.has("rotation")||props.has("scaleX")||props.has("scaleY")){
            const a=props.has("rotation")?r:Math.atan2(m[1],m[0]);
            const sx=finite(props.get("scaleX"),Math.hypot(m[0],m[1]));
            const sy=finite(props.get("scaleY"),Math.hypot(m[2],m[3]));
            m=[sx*Math.cos(a),sx*Math.sin(a),-sy*Math.sin(a),sy*Math.cos(a),m[4],m[5]];
        }
        return [m[0],m[1],m[2],m[3],finite(props.get("x"),m[4]/20)*20,finite(props.get("y"),m[5]/20)*20];
    }
    function show(o:Obj) {
        if(o.props.get("visible")===false)return false;
        ctx.globalAlpha*=Math.max(0,Math.min(1,finite(o.props.get("alpha"),1)));
        return true;
    }
    function hit(o:Obj,path:Path2D,masks:Path2D[]) {
        if(o.props.get("mouseEnabled")!==false) hitList.push({obj:o,path,masks});
    }
    function place(c:Clip,key:string,m:Matrix,ratio:number,masks:Path2D[]) {
        const o=nodes.get(c)?.children.get(key);
        if(!o) {ctx.transform(...m);return true}
        if(!show(o))return false;
        ctx.transform(...transform(o,m));
        if(!o.clip && !movie.buttons[o.symbol]) {
            const parent=o.parent!;
            const target=o.type==="Shape" && !o.props.has("name")?parent:o;
            hit(target,outline(o.symbol,ratio,ctx.getTransform()),masks);
        }
        return true;
    }
    function paint(o:Obj,masks:Path2D[],extras:boolean,level=0) {
        if(!extras) {
            saved(()=>{
                ctx.scale(20,20);
                const matrix=ctx.getTransform();
                for(const ink of o.ink) {
                    ctx.fillStyle=ink.fill;ctx.fill(ink.path);
                    const path=new Path2D();path.addPath(ink.path,matrix);hit(o,path,masks);
                }
                if(!o.symbol && short(o.type)==="TextField"){
                    ctx.font="12px sans-serif";ctx.fillStyle="#"+(int(read(o,"textColor"))&0xffffff).toString(16).padStart(6,"0");
                    ctx.fillText(string(read(o,"text")),2,14);
                }
            });
        } else if(level<32) for(const child of o.extra) {
            saved(()=>{
                if(show(child)){
                    ctx.transform(...transform(child,[1,0,0,1,0,0]));
                    paint(child,masks,false,level+1);paint(child,masks,true,level+1);
                }
            });
        }
    }
    let down:Obj|undefined,over:Obj|undefined;
    function pointer(type:string,e:PointerEvent) {
        if(!initialized || disabled)return;
        const rect=canvas.getBoundingClientRect();
        const x=(e.clientX-rect.left)*canvas.width/rect.width,y=(e.clientY-rect.top)*canvas.height/rect.height;
        const match=hitList.findLast(v=>ctx.isPointInPath(v.path,x,y,"evenodd") && v.masks.every(mask=>ctx.isPointInPath(mask,x,y)));
        const target=match?.obj??stage;
        function fire(o:Obj,name:string,bubble=true) {
            const event=new Obj("MouseEvent");
            event.props.set("stageX",x*movie.width/canvas.width);
            event.props.set("stageY",y*movie.height/canvas.height);
            event.props.set("buttonDown",!!e.buttons);
            dispatch(o,name,event,bubble);
        }
        update(()=>{
            if(type==="leave"||type==="cancel"){
                if(over){fire(over,"mouseOut");fire(over,"rollOut",false)}
                over=undefined;
                if(type==="cancel")down=undefined;
                return;
            }
            if(over!==target){
                if(over){fire(over,"mouseOut");fire(over,"rollOut",false)}
                over=target;fire(target,"mouseOver");fire(target,"rollOver",false);
            }
            if(type==="mouseDown")down=target;
            fire(target,type);
            if(type==="mouseUp"){
                if(target===down)fire(target,"click");
                down=undefined;
            }
        });
        let clickable=false;
        for(let p:Obj|undefined=target;p;p=p.parent) if(p.events.get("click")?.length || p.props.get("buttonMode"))clickable=true;
        if(clickable)canvas.style.cursor="pointer";
        else if(!buttons.some(b=>b.hit.some(h=>ctx.isPointInPath(h,x,y))))canvas.style.cursor="default";
    }
    function keyboard(type:string,e:KeyboardEvent) {
        if(!initialized || editor)return;
        const ev=new Obj("KeyboardEvent");
        ev.props.set("keyCode",e.keyCode);
        ev.props.set("charCode",e.key.length===1?e.key.charCodeAt(0):0);
        update(()=>dispatch(stage,type,ev));
    }
    return {sync,active:()=>active&&!disabled,place,pointer,keyboard,
        begin:()=>{hitList.length=0},
        layer:(c:Clip,masks:Path2D[],extra:boolean)=>{
            const node=nodes.get(c);if(node)paint(node,masks,extra);
        },
        button:(key:string,paths:Path2D[],masks:Path2D[])=>{
            const node=placements.get(key);if(node)for(const p of paths)hit(node,p,masks);
        },
        change:(b:Box)=>{
            const node=placements.get(b.key);if(node)update(()=>dispatch(node,"change",new Obj("Event"),true));
        }
    };
}
