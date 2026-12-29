use crate::text::string;
use anyhow::{bail, ensure, Context, Result};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use swf::avm1::{
    read::Reader,
    types::{Action as A, DefineFunction2, FunctionFlags, Value as Literal},
};

// Simple transport commands stay directly on the frame. Each script with
// control flow gets its own instruction space, stack and branch destinations.
pub fn actions(data: &[u8], version: u8) -> Result<Vec<Value>> {
    let (mut code, scripted) = block(data, version, 0)?;
    if scripted {
        Ok(vec![json!({"program": code})])
    } else {
        code.retain(|op| !op.is_null());
        Ok(code)
    }
}

fn literal(v: Literal, version: u8) -> Result<Value> {
    Ok(match v {
        Literal::Undefined => json!({"undef":true}),
        Literal::Null => Value::Null,
        Literal::Bool(x) => json!(x),
        Literal::Int(x) => json!(x),
        Literal::Float(x) if x.is_finite() => json!(x),
        Literal::Double(x) if x.is_finite() => json!(x),
        Literal::Str(s) => json!(string(s, version)),
        Literal::Register(r) => json!({"reg":r}),
        Literal::ConstantPool(i) => json!({"constant":i}),
        _ => bail!("non-finite AVM1 literal"),
    })
}

fn function(f: DefineFunction2, version: u8, depth: usize) -> Result<Value> {
    let name = string(f.name, version);
    ensure!(!name.is_empty(), "anonymous AVM1 function");
    let supported = FunctionFlags::SUPPRESS_THIS
        | FunctionFlags::SUPPRESS_SUPER
        | FunctionFlags::SUPPRESS_ARGUMENTS;
    ensure!(
        (f.flags - supported).is_empty(),
        "AVM1 object preloads in {name}"
    );
    let args: Vec<_> = f
        .params
        .iter()
        .map(|p| json!([string(p.name, version), p.register_index.map(|r| r.get())]))
        .collect();
    let (body, _) =
        block(f.actions, version, depth + 1).with_context(|| format!("in function {name}"))?;
    Ok(json!({"define":name,"args":args,"body":body}))
}

fn block(data: &[u8], version: u8, depth: usize) -> Result<(Vec<Value>, bool)> {
    ensure!(depth <= 12, "AVM1 function nesting limit");
    let mut reader = Reader::new(data, version);
    let mut code = Vec::new();
    let mut positions = BTreeMap::new();
    let mut branches = vec![];
    let mut scripted = false;
    while !reader.get_ref().is_empty() {
        let pc = data.len() - reader.get_ref().len();
        positions.insert(pc, code.len());
        let op = reader
            .read_action()
            .with_context(|| format!("action at byte {pc}"))?;
        let next = data.len() - reader.get_ref().len();
        ensure!(next > pc, "invalid action length");
        let instruction = match op {
            A::End => {
                positions.insert(next, code.len());
                break;
            }
            A::NextFrame => json!({"step":1}),
            A::PreviousFrame => json!({"step":-1}),
            A::Play => json!("play"),
            A::Stop => json!("stop"),
            A::StopSounds => json!("silence"),
            A::GotoFrame(f) => json!({"frame":f.frame}),
            A::WaitForFrame(w) => {
                scripted = true;
                json!({"wait":w.frame, "skip":w.num_actions_to_skip})
            }
            A::GotoLabel(f) => json!({"label":string(f.label, version)}),
            A::GetUrl(url) => {
                let target = string(url.url, version);
                swf_input::cli::warn(swf_input::tr_format!(
                    "已禁用外部跳转 {target}",
                    "Blocked external navigation to {target}"
                ));
                json!({"external":target})
            }
            other => {
                scripted = true;
                match other {
                    A::Push(p) => {
                        let values = p
                            .values
                            .into_iter()
                            .map(|v| literal(v, version))
                            .collect::<Result<Vec<_>>>()?;
                        json!({"push":values})
                    }
                    A::ConstantPool(p) => {
                        json!({"pool":p.strings.into_iter().map(|s|string(s,version)).collect::<Vec<_>>()})
                    }
                    A::StoreRegister(r) => json!({"save":r.register}),
                    A::GotoFrame2(f) => json!({"seek":f.scene_offset,"play":f.set_playing}),
                    A::DefineFunction(f) => function(f.into(), version, depth)?,
                    A::DefineFunction2(f) => function(f, version, depth)?,
                    A::If(_) | A::Jump(_) => {
                        let (offset, test) = match other {
                            A::If(j) => (j.offset, true),
                            A::Jump(j) => (j.offset, false),
                            _ => unreachable!(),
                        };
                        let dest = next
                            .checked_add_signed(offset as isize)
                            .context("negative branch")?;
                        branches.push((code.len(), dest));
                        json!({"test":test})
                    }
                    A::Add
                    | A::Add2
                    | A::Subtract
                    | A::Multiply
                    | A::Divide
                    | A::Modulo
                    | A::Increment
                    | A::Decrement
                    | A::StringAdd
                    | A::StringLength
                    | A::Equals
                    | A::Equals2
                    | A::StrictEquals
                    | A::StringEquals
                    | A::Less
                    | A::Less2
                    | A::Greater
                    | A::And
                    | A::Or
                    | A::Not
                    | A::ToNumber
                    | A::ToString
                    | A::ToInteger
                    | A::Trace
                    | A::Pop
                    | A::PushDuplicate
                    | A::StackSwap
                    | A::DefineLocal
                    | A::DefineLocal2
                    | A::GetVariable
                    | A::SetVariable
                    | A::CallFunction
                    | A::Return => json!({"op":format!("{other:?}")}),
                    _ => bail!("unsupported AVM1 action 0x{:02x} at byte {pc}", data[pc]),
                }
            }
        };
        code.push(instruction);
    }
    positions.insert(data.len(), code.len());
    // Only the instruction indices are exported. No raw bytes or offsets.
    for (index, dest) in branches {
        code[index]["branch"] = json!(positions
            .get(&dest)
            .context("branch outside action boundaries")?);
    }
    Ok((code, scripted))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn branches_must_land_on_an_instruction_boundary() {
        let mut bytes = [0x99, 2, 0, 5, 0, 0x81, 2, 0, 1, 0, 7, 0];
        let actions_out = actions(&bytes, 8).unwrap();
        assert_eq!(actions_out[0]["program"][0]["branch"], 2);
        bytes[3] = 1;
        assert!(actions(&bytes, 8).is_err());
        bytes[3] = 20;
        assert!(actions(&bytes, 8).is_err());
    }
}
