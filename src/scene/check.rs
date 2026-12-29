//! Validate references once all dictionaries (including nested definitions) exist.
//! Retain depths, frame numbers and masks even when a resource cannot be drawn.
use super::{Library, Message, Warnings};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};

pub(super) fn warn(out: &mut Warnings, msg: Message) {
    const LIMIT: usize = 64;
    if out.zh.len() > LIMIT {
        return;
    }
    let [zh, en] = msg.map(|s| s.chars().take(320).collect::<String>());
    if out
        .zh
        .iter()
        .zip(&out.en)
        .any(|(a, b)| a == &zh && b == &en)
    {
        return;
    }
    if out.zh.len() == LIMIT {
        out.zh.push("其余转换警告已省略".into());
        out.en.push("Further conversion warnings omitted".into());
    } else {
        out.zh.push(zh);
        out.en.push(en);
    }
}

fn id(value: &Value) -> Option<u16> {
    value.as_u64().and_then(|n| n.try_into().ok())
}

fn check_actions(
    code: &[Value],
    len: usize,
    labels: Option<&BTreeMap<String, usize>>,
    origin: &Message,
    warnings: &mut Warnings,
) {
    for cmd in code {
        if let Some(frame) = id(&cmd["frame"]) {
            if usize::from(frame) >= len {
                warn(
                    warnings,
                    bilingual!(origin;
                        "{origin} 跳转目标第 {} 帧越界，改用末帧 {len}",
                        "{origin}: target frame {} is out of range. Using the last frame ({len})",
                        u32::from(frame) + 1
                    ),
                );
            }
        }
        if let Some(label) = cmd["label"].as_str() {
            if !labels.is_some_and(|m| m.get(label).is_some_and(|n| *n < len)) {
                warn(
                    warnings,
                    bilingual!(origin;
                        "{origin} 找不到帧标签 {label}",
                        "{origin}: frame label {label} not found"
                    ),
                );
            }
        }
        for key in ["program", "body"] {
            if let Some(body) = cmd[key].as_array() {
                check_actions(body, len, labels, origin, warnings);
            }
        }
    }
}

impl Library {
    pub(super) fn validate(&mut self, root: &[Value]) {
        let mut edges: BTreeMap<u16, BTreeSet<u16>> = BTreeMap::new();
        let mut warnings = std::mem::take(&mut self.warnings);
        let mut reference = |owner: u16, symbol: u16, origin: &Message, out: &mut Warnings| {
            if self.clips.contains_key(&symbol) || self.buttons.contains_key(&symbol) {
                edges.entry(owner).or_default().insert(symbol);
            } else if !self.shapes.contains_key(&symbol)
                && !self.images.contains_key(&symbol)
                && !self.text.contains_key(&symbol)
                && !self.fields.contains_key(&symbol)
            {
                warn(
                    out,
                    bilingual!(origin;
                        "{origin} 缺少显示对象 {symbol}，跳过该对象",
                        "{origin}: skipping missing display object {symbol}"
                    ),
                );
            }
        };
        let sound = |cue: &Value, origin: &Message, out: &mut Warnings| {
            if let Some(k) = id(&cue["id"]) {
                if !self.sounds.contains_key(&k) {
                    warn(
                        out,
                        bilingual!(origin;
                            "{origin} 缺少声音 {k}，跳过该音效",
                            "{origin}: skipping missing sound {k}"
                        ),
                    );
                } else if let (Some(a), Some(b)) = (cue["start"].as_u64(), cue["end"].as_u64()) {
                    if a >= b {
                        warn(
                            out,
                            bilingual!(origin;
                                "{origin} 声音 {k} 的播放区间为空",
                                "{origin}: sound {k} has an empty playback range"
                            ),
                        )
                    }
                }
            }
        };
        for (&k, b) in &self.buttons {
            let origin = bilingual!("按钮 {k}", "Button {k}");
            for part in b["parts"].as_array().unwrap() {
                if let Some(n) = id(&part[1]) {
                    reference(k, n, &origin, &mut warnings);
                }
            }
            if let Some(events) = b["audio"].as_object() {
                for v in events.values() {
                    sound(v, &origin, &mut warnings);
                }
            }
        }
        let mut seen_buttons = BTreeSet::new();
        let clips = self
            .clips
            .iter()
            .map(|(&k, v)| (k, v.as_array().unwrap().as_slice()));
        for (owner, frames) in std::iter::once((0, root)).chain(clips) {
            let labels = self.labels.get(&owner);
            for (i, frame) in frames.iter().enumerate() {
                let origin = bilingual!(
                    "时间轴 {owner} 第 {} 帧",
                    "Timeline {owner}, frame {}",
                    i + 1
                );
                for edit in frame[0].as_array().unwrap() {
                    let Some(n) = id(&edit[1]) else { continue };
                    reference(owner, n, &origin, &mut warnings);
                    if let Some(button) = self.buttons.get(&n) {
                        if seen_buttons.insert((owner, n)) {
                            for event in button["events"].as_array().unwrap() {
                                check_actions(
                                    event[1].as_array().unwrap(),
                                    frames.len(),
                                    labels,
                                    &bilingual!(origin; "{origin} 按钮 {n}", "{origin}, button {n}"),
                                    &mut warnings,
                                );
                            }
                        }
                    }
                }
                for cue in frame[1].as_array().unwrap() {
                    sound(cue, &origin, &mut warnings);
                }
                check_actions(
                    frame[2].as_array().unwrap(),
                    frames.len(),
                    labels,
                    &origin,
                    &mut warnings,
                );
            }
        }
        for (&k, shape) in &self.shapes {
            for draw in shape.as_array().unwrap() {
                for paint in [&draw["paint"], &draw["target"]["paint"]] {
                    if let Some(n) = id(&paint["bitmap"]) {
                        if !self.images.contains_key(&n) {
                            warn(
                                &mut warnings,
                                bilingual!(
                                    "图形 {k} 缺少位图 {n}，使用红色填充",
                                    "Shape {k}: missing bitmap {n}. Using a red fill"
                                ),
                            );
                        }
                    } else if let Some(m) = paint["matrix"].as_array() {
                        let v = |i: usize| m[i].as_f64().unwrap_or(0.);
                        if v(0) * v(3) == v(1) * v(2) {
                            warn(
                                &mut warnings,
                                bilingual!(
                                    "图形 {k} 渐变矩阵不可逆，使用首个颜色",
                                    "Shape {k}: non-invertible gradient matrix. Using the first color"
                                ),
                            );
                        }
                    }
                }
            }
        }
        for (&k, text) in &mut self.text {
            for run in text["runs"].as_array_mut().unwrap() {
                let font = id(&run["font"]).unwrap();
                let count = self
                    .fonts
                    .get(&font)
                    .and_then(|f| f["glyphs"].as_array())
                    .map(Vec::len);
                let positions = run["positions"].as_array_mut().unwrap();
                if let Some(count) = count {
                    let before = positions.len();
                    positions.retain(|p| p[0].as_u64().is_some_and(|n| n < count as u64));
                    if positions.len() != before {
                        warn(
                            &mut warnings,
                            bilingual!(
                                "文本 {k} 跳过字体 {font} 中 {} 个无效字形",
                                "Text {k}: skipped {} invalid glyphs in font {font}",
                                before - positions.len()
                            ),
                        );
                    }
                } else {
                    warn(
                        &mut warnings,
                        bilingual!(
                            "文本 {k} 缺少字体 {font}，跳过对应字形",
                            "Text {k}: missing font {font}. Skipping affected glyphs"
                        ),
                    );
                    positions.clear();
                }
            }
            text["runs"]
                .as_array_mut()
                .unwrap()
                .retain(|r| !r["positions"].as_array().unwrap().is_empty());
        }
        for (&k, field) in &self.fields {
            if let Some(n) = id(&field["font"]) {
                if !self.fonts.contains_key(&n) {
                    warn(
                        &mut warnings,
                        bilingual!(
                            "文本框 {k} 缺少字体 {n}，使用系统字体",
                            "Text field {k}: missing font {n}. Using a system font"
                        ),
                    );
                }
            }
        }
        // An edge may only be active on a later frame. Never remove a symbol
        // from the dictionary based on this conservative reachability test.
        let mut done = BTreeSet::new();
        let mut active = BTreeSet::new();
        for &start in edges.keys() {
            let mut stack = vec![(start, false)];
            while let Some((n, exit)) = stack.pop() {
                if exit {
                    active.remove(&n);
                    done.insert(n);
                } else if !done.contains(&n) {
                    if !active.insert(n) {
                        warn(
                            &mut warnings,
                            bilingual!(
                                "显示对象 {n} 存在循环引用，播放时限制递归",
                                "Display object {n}: circular reference. Recursion will be limited during playback"
                            ),
                        );
                        continue;
                    }
                    stack.push((n, true));
                    if let Some(children) = edges.get(&n) {
                        stack.extend(children.iter().map(|&k| (k, false)));
                    }
                }
            }
        }
        self.warnings = warnings;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn references_are_checked_after_collection_including_nested_scripts() {
        let mut lib = Library::default();
        lib.clips.insert(
            7,
            json!([[[[1,8]],[],[{"program":[{"frame":5},{"label":"lost"}]}]]]),
        );
        lib.buttons.insert(
            8,
            json!({"parts":[[1,7]],"events":[],"audio":{"8":{"id":77}}}),
        );
        lib.shapes.insert(9, json!([{"paint":{"bitmap":55}}]));
        lib.validate(&[json!([[[1, 7], [2, 9], [3, 40], [4]], [], []])]);
        let log = lib.warnings.zh.join("\n");
        for text in [
            "时间轴 7 第 1 帧",
            "第 6 帧越界",
            "帧标签 lost",
            "声音 77",
            "位图 55",
            "显示对象 40",
            "循环引用",
        ] {
            assert!(log.contains(text), "{log}");
        }
        assert!(!log.contains("缺少显示对象 7"));
    }
    #[test]
    fn bad_glyphs_preserve_surviving_positions_and_valid_resources() {
        let mut lib = Library::default();
        lib.text.insert(
            1,
            json!({"runs":[
            {"font":5,"positions":[[0,25],[45,125],[1,250]]},
            {"font":12,"positions":[[0,300]]}]}),
        );
        lib.fonts.insert(5, json!({"glyphs":[[],[]]}));
        lib.shapes.insert(
            3,
            json!([
                {"paint":{"matrix":[1,2,2,4,3,4]}},
                {"paint":{"bitmap":65535}}
            ]),
        );
        lib.images.insert(65535, "test image".to_string());
        lib.validate(&[json!([[], [], []])]);
        assert_eq!(
            lib.text[&1]["runs"],
            json!([{"font":5,"positions":[[0,25],[1,250]]}])
        );
        let log = lib.warnings.zh.join("\n");
        for key in ["无效字形", "缺少字体 12", "渐变矩阵不可逆"] {
            assert!(log.contains(key), "{log}");
        }
        assert!(!log.contains("缺少位图"));
    }

    #[test]
    fn diagnostics_are_bounded_and_deduplicated() {
        let mut warnings = Warnings::default();
        for n in 0..1000 {
            warn(&mut warnings, bilingual!("{}", "item {}", n / 10));
        }
        assert_eq!(warnings.zh.len(), 65);
        assert_eq!(warnings.en.len(), 65);
        assert_eq!(warnings.en[1], "item 1");
        assert!(warnings.en.last().unwrap().contains("omitted"));
        assert_eq!(warnings.zh[1], "1");
        assert!(warnings.zh.last().unwrap().contains("省略"));
    }
}
