//! Lower ABC to resolved class descriptions and operations. Only the
//! conversion process sees the ABC reader, pools, byte offsets and bytecode.
use anyhow::{bail, ensure, Context, Result};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use swf::{
    avm2::{read::Reader, types::*},
    extensions::ReadSwfExt,
    Tag,
};

pub fn compile(tags: &[Tag], warnings: &mut Vec<[String; 2]>) -> Result<Option<Value>> {
    let mut modules = Vec::new();
    let mut links = BTreeMap::new();
    for t in tags {
        let data = match t {
            Tag::DoAbc(bytes) => *bytes,
            Tag::DoAbc2(block) => block.data,
            Tag::SymbolClass(items) => {
                for item in items {
                    links.insert(item.id, crate::text::string(item.class_name, 9));
                }
                continue;
            }
            _ => continue,
        };
        ensure!(data.len() <= 16 * 1024 * 1024, "ABC module exceeds 16 MiB");
        let file = std::panic::catch_unwind(|| Reader::new(data).read())
            .map_err(|_| anyhow::anyhow!("invalid ABC index"))?
            .context("invalid DoABC")?;
        let module = Lower(&file)
            .module(warnings)
            .with_context(|| format!("ABC module {}", modules.len()))?;
        modules.push(module);
    }
    if modules.is_empty() && links.is_empty() {
        return Ok(None);
    }
    for (id, name) in &links {
        if !modules.iter().any(|m| {
            m["classes"]
                .as_array()
                .unwrap()
                .iter()
                .any(|c| c["name"] == *name)
        }) {
            warnings.push([
                format!("AS3 元件 {id} 找不到类 {name} 的定义"),
                format!("AS3 symbol {id} has no class definition for {name}"),
            ]);
        }
    }
    Ok(Some(json!({"links":links,"modules":modules})))
}

struct Lower<'a>(&'a AbcFile);

fn at<T>(list: &[T], index: u32) -> Result<&T> {
    list.get(index.wrapping_sub(1) as usize)
        .with_context(|| format!("invalid constant index {index}"))
}

impl Lower<'_> {
    fn string(&self, id: Index<String>) -> Result<String> {
        if id.0 == 0 {
            return Ok(String::new());
        }
        Ok(String::from_utf8_lossy(at(&self.0.constant_pool.strings, id.0)?).into_owned())
    }
    fn name(&self, id: Index<Multiname>) -> Result<String> {
        if id.0 == 0 {
            return Ok("*".into());
        }
        let pool = &self.0.constant_pool;
        match at(&pool.multinames, id.0)? {
            Multiname::QName { namespace, name } => {
                let local = self.string(*name)?;
                if namespace.0 != 0 {
                    if let Namespace::Package(ns) | Namespace::PackageInternal(ns) =
                        at(&pool.namespaces, namespace.0)?
                    {
                        let package = self.string(*ns)?;
                        if !package.is_empty() {
                            return Ok(format!("{package}.{local}"));
                        }
                    }
                }
                Ok(local)
            }
            Multiname::Multiname { name, .. } => self.string(*name),
            Multiname::MultinameL { .. } => Ok(String::new()),
            Multiname::TypeName { .. } => Ok("Vector".into()),
            _ => bail!("unsupported runtime namespace {}", id.0),
        }
    }
    fn literal(&self, v: &DefaultValue) -> Result<Value> {
        use DefaultValue as D;
        let pool = &self.0.constant_pool;
        Ok(match v {
            D::Int(i) => json!(at(&pool.ints, i.0)?),
            D::Uint(i) => json!(at(&pool.uints, i.0)?),
            D::Double(i) => json!(at(&pool.doubles, i.0)?),
            D::String(i) => json!(self.string(*i)?),
            D::False => json!(false),
            D::True => json!(true),
            D::Null => Value::Null,
            D::Undefined => json!({"undef":true}),
            _ => bail!("namespace constant is unsupported"),
        })
    }
    fn method(&self, i: Index<Method>) -> Result<u32> {
        ensure!(
            (i.0 as usize) < self.0.methods.len(),
            "invalid method {}",
            i.0
        );
        Ok(i.0)
    }
    fn traits(&self, items: &[Trait]) -> Result<Vec<Value>> {
        let mut result = vec![];
        for item in items {
            let name = self.name(item.name)?;
            let t = match &item.kind {
                TraitKind::Slot {
                    slot_id,
                    type_name,
                    value,
                }
                | TraitKind::Const {
                    slot_id,
                    type_name,
                    value,
                } => {
                    let kind = self.name(*type_name)?;
                    let val = if let Some(v) = value {
                        self.literal(v)?
                    } else {
                        match kind.as_str() {
                            "int" | "uint" => json!(0),
                            "Number" => json!({"nan":true}),
                            "Boolean" => json!(false),
                            "*" => json!({"undef":true}),
                            _ => Value::Null,
                        }
                    };
                    json!({"name":name,"slot":slot_id,"type":kind,"value":val})
                }
                TraitKind::Function {
                    function: method, ..
                }
                | TraitKind::Method { method, .. } => {
                    json!({"name":name,"method":self.method(*method)?})
                }
                TraitKind::Getter { method, .. } => {
                    json!({"name":name,"get":self.method(*method)?})
                }
                TraitKind::Setter { method, .. } => {
                    json!({"name":name,"set":self.method(*method)?})
                }
                TraitKind::Class { class, slot_id } => {
                    json!({"name":name,"class":self.class(class.0)?,"slot":slot_id})
                }
            };
            result.push(t);
        }
        Ok(result)
    }
    fn class(&self, i: u32) -> Result<String> {
        self.name(
            self.0
                .instances
                .get(i as usize)
                .context("invalid class index")?
                .name,
        )
    }
    fn module(&self, warnings: &mut Vec<[String; 2]>) -> Result<Value> {
        let mut classes = vec![];
        for (inst, class) in self.0.instances.iter().zip(&self.0.classes) {
            classes.push(
                json!({"name":self.name(inst.name)?,"base":self.name(inst.super_name)?,
                "init":self.method(inst.init_method)?,"staticInit":self.method(class.init_method)?,
                "traits":self.traits(&inst.traits)?,"statics":self.traits(&class.traits)?}),
            );
        }
        let mut scripts = vec![];
        for s in &self.0.scripts {
            scripts
                .push(json!({"init":self.method(s.init_method)?,"traits":self.traits(&s.traits)?}));
        }
        let mut methods = vec![];
        for (i, m) in self.0.methods.iter().enumerate() {
            let Some(index) = m.body else {
                methods.push(json!({"error":["缺少方法体","method has no body"]}));
                continue;
            };
            let body = &self.0.method_bodies[index.0 as usize];
            let defaults = m
                .params
                .iter()
                .map(|p| {
                    p.default_value
                        .as_ref()
                        .map(|v| self.literal(v))
                        .unwrap_or_else(|| Ok(json!({"undef":true})))
                })
                .collect::<Result<Vec<_>>>()?;
            let result = if !body.exceptions.is_empty() {
                Err(anyhow::anyhow!("exception handlers"))
            } else if m
                .flags
                .intersects(MethodFlags::NEED_REST | MethodFlags::NEED_ARGUMENTS)
            {
                Err(anyhow::anyhow!("variadic method"))
            } else {
                self.code(&body.code, body.num_locals)
            };
            match result {
                Ok(code) => {
                    methods.push(json!({"code":code,"defaults":defaults,"locals":body.num_locals}))
                }
                Err(err) => {
                    let msg = [
                        format!("已跳过 AS3 方法 {i}，{err}"),
                        format!("AS3 method {i} omitted: {err}"),
                    ];
                    methods.push(json!({"error":msg}));
                    warnings.push(msg);
                }
            }
        }
        Ok(json!({"classes":classes,"scripts":scripts,"methods":methods}))
    }

    fn code(&self, src: &[u8], locals: u32) -> Result<Vec<Value>> {
        use Op::*;
        ensure!(locals <= 4096, "too many local registers");
        let pool = &self.0.constant_pool;
        let mut reader = Reader::new(src);
        let mut positions = BTreeMap::new();
        let mut jumps = vec![];
        let mut out = vec![];
        while !reader.as_slice().is_empty() {
            let pos = src.len() - reader.as_slice().len();
            positions.insert(pos, out.len());
            let op = reader
                .read_op()
                .with_context(|| format!("invalid instruction at {pos}"))?;
            let next = src.len() - reader.as_slice().len();
            let token = || {
                format!("{op:?}")
                    .split_whitespace()
                    .next()
                    .unwrap()
                    .to_string()
            };
            let ins = match op {
                Debug { .. }
                | DebugFile { .. }
                | DebugLine { .. }
                | BkptLine { .. }
                | Nop
                | Label
                | Timestamp => continue,
                PushByte { value } => json!(["literal", value as i8]),
                PushShort { value } => json!(["literal", value]),
                PushString { value } => json!(["literal", self.string(value)?]),
                PushInt { value } => json!(["literal", at(&pool.ints, value.0)?]),
                PushUint { value } => json!(["literal", at(&pool.uints, value.0)?]),
                PushDouble { value } => {
                    let v = *at(&pool.doubles, value.0)?;
                    if v.is_finite() {
                        json!(["literal", v])
                    } else {
                        json!(["number", v.to_string()])
                    }
                }
                PushTrue => json!(["literal", true]),
                PushFalse => json!(["literal", false]),
                PushNull => json!(["literal", null]),
                GetLocal { index }
                | SetLocal { index }
                | Kill { index }
                | IncLocal { index }
                | IncLocalI { index }
                | DecLocal { index }
                | DecLocalI { index } => {
                    ensure!(index < locals, "register {index} out of bounds");
                    json!([token(), index])
                }
                GetScopeObject { index } => json!(["scope", index]),
                GetOuterScope { index }
                | GetSlot { index }
                | SetSlot { index }
                | GetGlobalSlot { index }
                | SetGlobalSlot { index } => json!([token(), index]),
                GetProperty { index }
                | SetProperty { index }
                | InitProperty { index }
                | GetLex { index }
                | GetSuper { index }
                | SetSuper { index }
                | FindPropStrict { index }
                | FindProperty { index }
                | FindDef { index }
                | Coerce { index }
                | IsType { index }
                | DeleteProperty { index } => json!([token(), self.name(index)?]),
                AsType { type_name } => json!(["AsType", self.name(type_name)?]),
                CallProperty { index, num_args }
                | CallPropVoid { index, num_args }
                | CallPropLex { index, num_args }
                | ConstructProp { index, num_args }
                | CallSuper { index, num_args }
                | CallSuperVoid { index, num_args } => {
                    json!([token(), self.name(index)?, num_args])
                }
                Call { num_args }
                | Construct { num_args }
                | ConstructSuper { num_args }
                | NewArray { num_args }
                | NewObject { num_args } => json!([token(), num_args]),
                NewClass { index } => json!(["class", self.class(index.0)?]),
                NewFunction { index } => json!(["function", self.method(index)?]),
                CallStatic { index, num_args } => json!(["static", self.method(index)?, num_args]),
                Jump { offset }
                | IfEq { offset }
                | IfNe { offset }
                | IfStrictEq { offset }
                | IfStrictNe { offset }
                | IfLt { offset }
                | IfLe { offset }
                | IfGt { offset }
                | IfGe { offset }
                | IfNlt { offset }
                | IfNle { offset }
                | IfNgt { offset }
                | IfNge { offset }
                | IfTrue { offset }
                | IfFalse { offset } => {
                    jumps.push((out.len(), 1, next.checked_add_signed(offset as isize)));
                    json!([token(), 0])
                }
                LookupSwitch(ref table) => {
                    let mut row = vec![json!("switch")];
                    for offset in
                        std::iter::once(&table.default_offset).chain(table.case_offsets.iter())
                    {
                        jumps.push((
                            out.len(),
                            row.len(),
                            pos.checked_add_signed(*offset as isize),
                        ));
                        row.push(json!(0));
                    }
                    Value::Array(row)
                }
                Add | AddI | Subtract | SubtractI | Multiply | MultiplyI | Divide | Modulo
                | Negate | NegateI | Not | BitAnd | BitOr | BitXor | BitNot | LShift | RShift
                | URShift | Increment | IncrementI | Decrement | DecrementI | LessThan
                | LessEquals | GreaterThan | GreaterEquals | Equals | StrictEquals | IsTypeLate
                | AsTypeLate | InstanceOf | PushScope | PopScope | GetGlobalScope
                | PushUndefined | PushNaN | Pop | Dup | Swap | ReturnVoid | ReturnValue
                | ConvertB | ConvertD | ConvertI | ConvertO | ConvertS | ConvertU | CoerceA
                | CoerceB | CoerceD | CoerceI | CoerceO | CoerceS | CoerceU | TypeOf
                | NewActivation | Throw => json!([token()]),
                _ => bail!("unsupported {} at {pos}", token()),
            };
            out.push(ins);
        }
        positions.insert(src.len(), out.len());
        for (i, arg, offset) in jumps {
            let dest = offset
                .and_then(|n| positions.get(&n))
                .context("branch outside instruction boundaries")?;
            out[i][arg] = json!(dest);
        }
        Ok(out)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn empty() -> AbcFile {
        Reader::new(&[16, 0, 46, 0, 1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0])
            .read()
            .unwrap()
    }
    #[test]
    fn lowers_signed_literals_and_rebases_branches() {
        let f = empty();
        let code = Lower(&f)
            .code(&[0x24, 255, 0x11, 2, 0, 0, 0x24, 1, 0x47], 1)
            .unwrap();
        assert_eq!(code[0], json!(["literal", -1]));
        assert_eq!(code[1], json!(["IfTrue", 3]));
        assert!(Lower(&f).code(&[0x10, 1, 0, 0, 0x24, 1, 0x47], 1).is_err());
    }
    #[test]
    fn switch_uses_start_relative_offsets() {
        let f = empty();
        let code = Lower(&f)
            .code(&[0x1b, 8, 0, 0, 0, 9, 0, 0, 0x47, 0x47], 1)
            .unwrap();
        assert_eq!(code[0], json!(["switch", 1, 2]));
    }
    #[test]
    fn invalid_pool_and_register_are_rejected() {
        let f = empty();
        assert!(Lower(&f).code(&[0x2c, 2], 1).is_err());
        assert!(Lower(&f).code(&[0x62, 1], 1).is_err());
    }
}
