// The only values an animation can read or write are scalars in its own
// frame, function or register map. No browser objects are exposed to scripts.
type Scalar = string|number|boolean|null|undefined;
type Operand = Scalar|{constant:number}|{reg:number}|{undef:true};
type Definition = {define:string,args:[string,number|null][],body:Instruction[]};
type Instruction = Transport|null|{push:Operand[]}|{pool:string[]}|{save:number}|
    {seek:number,play:boolean}|Definition|{test:boolean,branch:number}|{op:string}|{wait:number,skip:number};
type Routine = {definition:Definition,pool:string[]};

// Offline files have no download progress. For a closed opening loop only,
// enter it once and let the author's jump back re-evaluate the original guard.
function openingLoop(t:Frame[]) {
    const actions=t[0][2],cmd=actions[0];
    if (actions.length!==1 || typeof cmd!=="object" || !("program" in cmd)) return;
    const [guard,jump,play]=cmd.program;
    if (cmd.program.length!==3 || !guard || typeof guard!=="object" || !("wait" in guard) ||
        guard.skip!==2 || !jump || typeof jump!=="object" || !("frame" in jump) || play!=="play" ||
        jump.frame<2 || jump.frame>guard.wait || guard.wait>=t.length) return;
    // An intervening action can stop or redirect the loop. In that case
    // use the ordinary local-file test instead of forcing an opening pass.
    for (let i=1;i<jump.frame-1;i++) if (t[i][2].length) return;
    const back=t[jump.frame-1][2];
    if (back.length===2 && typeof back[0]==="object" && "frame" in back[0] &&
        back[0].frame===0 && back[1]==="play")
        return {guard,exit:jump.frame,stop:t[jump.frame][2][0]==="silence"};
}
const opening=openingLoop(movie.timeline);
let pendingGuard=opening?.guard;

function execute(c:Clip,program:Instruction[],apply:(op:Transport)=>void) {
    let budget=10000;
    function interpret(code:Instruction[],pool:string[],locals:Map<string,Scalar>,regs:Scalar[],depth:number):Scalar {
        const stack:Scalar[]=[];
        function pop() {
            if (!stack.length) throw Error("缺少参数");
            return stack.pop();
        }
        function push(v:Scalar) {
            if (stack.length>=1024 || (typeof v==="string" && v.length>65536)) throw Error("数据超限");
            stack.push(v);
        }
        function read(name:string):Scalar {
            if (locals.has(name)) return locals.get(name);
            if (c.vars.has(name)) return c.vars.get(name);
            if (name==="_currentframe") return c.frame+1;
            if (name==="_totalframes") return c.timeline.length;
            for (const [,id] of c.lists[c.frame]) {
                const field=movie.fields?.[id];
                if (field?.variable===name) return field.html?plainText(field.initial):field.initial;
            }
        }
        for (let pc=0;pc<code.length;) {
            if (--budget<0) throw Error("执行步数超限");
            const ins=code[pc++];
            if (ins===null) continue;
            if (typeof ins==="string") { apply(ins);continue }
            if ("wait" in ins) {
                if (ins===pendingGuard) {
                    pendingGuard=undefined;
                    pc+=ins.skip;
                } else if (ins.wait>=c.timeline.length) pc+=ins.skip;
            } else if ("push" in ins) {
                for (const entry of ins.push) {
                    if (entry===null || typeof entry!=="object") push(entry);
                    else if ("constant" in entry) push(pool[entry.constant]);
                    else if ("reg" in entry) push(regs[entry.reg]);
                    else push(undefined);
                }
            } else if ("pool" in ins) pool=ins.pool;
            else if ("save" in ins) regs[ins.save]=stack.at(-1);
            else if ("define" in ins) c.functions.set(ins.define,{definition:ins,pool});
            else if ("branch" in ins) {
                if (!ins.test || pop()) pc=ins.branch;
            } else if ("seek" in ins) {
                const value=pop();
                if (typeof value==="string" && !/^\d+$/.test(value)) apply({label:value});
                else {
                    const frame=Math.trunc(Number(value))-1+ins.seek;
                    if (Number.isFinite(frame)) apply({frame:Math.max(0,Math.min(c.timeline.length-1,frame))});
                }
                apply(ins.play?"play":"stop");
            } else if ("op" in ins) {
                switch(ins.op) {
                    case "Pop": case "Trace": pop();break;
                    case "PushDuplicate": push(stack.at(-1));break;
                    case "StackSwap": {const b=pop(),a=pop();push(b);push(a);break}
                    case "GetVariable": push(read(String(pop())));break;
                    case "SetVariable": case "DefineLocal": {
                        const value=pop(),name=String(pop());
                        const dest=ins.op==="DefineLocal" || locals.has(name)?locals:c.vars;
                        dest.set(name,value);
                        break;
                    }
                    case "DefineLocal2": {
                        const name=String(pop());
                        if (!locals.has(name)) locals.set(name,undefined);
                        break;
                    }
                    case "CallFunction": {
                        const name=String(pop()),n=Number(pop()),fn=c.functions.get(name);
                        if (!fn) throw Error("未知函数 "+name);
                        if (depth>=24 || !Number.isInteger(n) || n<0 || n>stack.length) throw Error("函数参数或调用深度超限");
                        const {args,body}=fn.definition;
                        const frame=new Map<string,Scalar>(),registers:Scalar[]=[];
                        const actual=stack.splice(stack.length-n,n).reverse();
                        args.forEach(([key,r],i)=>{
                            if (r===null) frame.set(key,actual[i]);
                            else registers[r]=actual[i];
                        });
                        push(interpret(body,fn.pool,frame,registers,depth+1));
                        break;
                    }
                    case "Return": return pop();
                    case "Not": push(!pop());break;
                    case "Increment": push(Number(pop())+1);break;
                    case "Decrement": push(Number(pop())-1);break;
                    case "ToInteger": push(Math.trunc(Number(pop())));break;
                    case "ToNumber": push(Number(pop()));break;
                    case "ToString": push(String(pop()));break;
                    case "StringLength": push(String(pop()).length);break;
                    default: {
                        const b=pop(),a=pop(),x=Number(a),y=Number(b);
                        switch(ins.op) {
                            case "Add": push(x+y);break;
                            case "Add2": push(typeof a==="string"||typeof b==="string"?String(a)+String(b):x+y);break;
                            case "StringAdd": push(String(a)+String(b));break;
                            case "Subtract": push(x-y);break;
                            case "Multiply": push(x*y);break;
                            case "Divide": push(x/y);break;
                            case "Modulo": push(x%y);break;
                            case "And": push(!!a && !!b);break;
                            case "Or": push(!!a || !!b);break;
                            case "Equals": push(x===y);break;
                            case "Equals2": push(a==b);break;
                            case "StrictEquals": push(a===b);break;
                            case "StringEquals": push(String(a)===String(b));break;
                            case "Less": push(x<y);break;
                            case "Less2": push(typeof a==="string"&&typeof b==="string"?a<b:x<y);break;
                            case "Greater": push(typeof a==="string"&&typeof b==="string"?a>b:x>y);break;
                            default: throw Error("未知操作 "+ins.op);
                        }
                    }
                }
            } else apply(ins);
        }
    }
    try { interpret(program,[],c.vars,[],0) }
    catch (error) {
        // The stack belongs to this block. Continue with the next independent action.
        fault("AVM1 时间轴 "+c.id,error);
    }
}
