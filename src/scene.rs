use crate::{bitmap, sound, text, vector};
use anyhow::{bail, ensure, Result};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use swf::{ColorTransform, Matrix, PlaceObjectAction, Tag};

use crate::actions::actions;

// Keep both versions of a warning until the CLI or the browser displays it.
// A localized prefix (e.g. the timeline and frame) uses the same language.
type Message = [String; 2];
macro_rules! bilingual {
    ($($prefix:ident;)? $zh:literal, $en:literal $(, $arg:expr)* $(,)?) => {
        [
            format!($zh $(, $arg)* $(, $prefix = $prefix[0])?),
            format!($en $(, $arg)* $(, $prefix = $prefix[1])?),
        ]
    };
}

#[derive(Default)]
struct Warnings {
    zh: Vec<String>,
    en: Vec<String>,
}

mod check;
use check::warn;

fn resource<T>(warnings: &mut Warnings, kind: [&str; 2], id: u16, result: Result<T>) -> Option<T> {
    match result {
        Ok(item) => Some(item),
        Err(err) => {
            warn(
                warnings,
                bilingual!(kind;
                    "{kind} {id} 已跳过，{err:#}",
                    "Skipped {kind} {id}: {err:#}"
                ),
            );
            None
        }
    }
}

#[derive(Clone, Copy, Default)]
struct Instance {
    id: u16,
    matrix: Matrix,
    color: ColorTransform,
    ratio: u16,
    mask: u16,
    born: usize,
}
impl Instance {
    fn export(self, depth: u16) -> Value {
        // Emit a full resolved instance for each change. Replace inherits the
        // previous transform, whereas Place resets omitted attributes.
        let m = vector::matrix(self.matrix);
        let color = (self.color != ColorTransform::IDENTITY).then(|| vector::transform(self.color));
        json!([depth, self.id, m, color, self.ratio, self.mask, self.born])
    }
}

#[derive(Default)]
struct Library {
    version: u8,
    images: BTreeMap<u16, String>,
    fonts: BTreeMap<u16, Value>,
    text: BTreeMap<u16, Value>,
    fields: BTreeMap<u16, Value>,
    labels: BTreeMap<u16, BTreeMap<String, usize>>,
    streams: BTreeMap<u16, Value>,
    warnings: Warnings,
    names: BTreeMap<u16, BTreeMap<String, String>>,
    shapes: BTreeMap<u16, Value>,
    buttons: BTreeMap<u16, Value>,
    clips: BTreeMap<u16, Value>,
    sounds: BTreeMap<u16, Value>,
    background: Option<[u8; 4]>,
}

impl Library {
    fn image(&mut self, id: u16, decoded: Result<image::RgbaImage>) -> Result<()> {
        if let Some(img) = resource(&mut self.warnings, ["位图", "bitmap"], id, decoded) {
            self.images.insert(id, bitmap::png(img)?);
        }
        Ok(())
    }
    fn script(&mut self, data: &[u8], origin: Message) -> Vec<Value> {
        actions(data, self.version).unwrap_or_else(|err| {
            warn(
                &mut self.warnings,
                bilingual!(origin;
                    "{origin} 跳过无法编译的 AVM1 动作块，{err:#}",
                    "{origin}: skipped an invalid AVM1 action block: {err:#}"
                ),
            );
            Vec::new()
        })
    }
    fn timeline(
        &mut self,
        tags: &[Tag],
        num_frames: u16,
        owner: u16,
        nesting: usize,
    ) -> Result<(Vec<Value>, Value)> {
        ensure!(nesting < 32, "too many nested clips");
        let mut display = BTreeMap::<u16, Instance>::new();
        let mut frames = Vec::new();
        let mut track = Some(sound::Track::default());
        let mut tables: &[u8] = &[];
        let (mut edits, mut cues, mut commands) = (Vec::new(), Vec::new(), Vec::new());
        for t in tags {
            match t {
                Tag::JpegTables(bytes) => tables = bytes,
                Tag::DefineBits { id, jpeg_data } => {
                    self.image(*id, bitmap::encoded(jpeg_data, tables, &[]))?;
                }
                Tag::DefineBitsJpeg2 { id, jpeg_data } => {
                    self.image(*id, bitmap::encoded(jpeg_data, &[], &[]))?;
                }
                Tag::DefineBitsJpeg3(b) => {
                    self.image(b.id, bitmap::encoded(b.data, &[], b.alpha_data))?;
                }
                Tag::DefineBitsLossless(b) => {
                    self.image(b.id, bitmap::lossless(b))?;
                }
                Tag::DefineFont(f) => {
                    if let Some(font) =
                        resource(&mut self.warnings, ["字体", "font"], f.id, text::classic(f))
                    {
                        self.fonts.insert(f.id, font);
                    }
                }
                Tag::DefineFontInfo(f) => {
                    if let Some(font) = self.fonts.get_mut(&f.id) {
                        text::info(font, f, self.version);
                    } else {
                        warn(
                            &mut self.warnings,
                            bilingual!(
                                "字体 {} 未定义，忽略字体信息",
                                "Font {} is undefined. Ignoring font information",
                                f.id
                            ),
                        );
                    }
                }
                Tag::DefineFont2(f) => {
                    if let Some(font) = resource(
                        &mut self.warnings,
                        ["字体", "font"],
                        f.id,
                        text::embedded(f, self.version),
                    ) {
                        self.fonts.insert(f.id, font);
                    }
                }
                Tag::DefineFont4(f) => {
                    if let Some(font) = resource(
                        &mut self.warnings,
                        ["字体", "font"],
                        f.id,
                        text::opentype(f, self.version),
                    ) {
                        self.fonts.insert(f.id, font);
                    }
                }
                Tag::DefineText(t) | Tag::DefineText2(t) => {
                    if let Some(runs) = resource(
                        &mut self.warnings,
                        ["静态文本", "static text"],
                        t.id,
                        text::fixed(t),
                    ) {
                        self.text.insert(t.id, runs);
                    }
                }
                Tag::DefineEditText(t) => {
                    self.fields.insert(t.id(), text::field(t, self.version));
                }
                Tag::DefineFontAlignZones { .. }
                | Tag::DefineFontName { .. }
                | Tag::CsmTextSettings(_)
                | Tag::DefineSceneAndFrameLabelData(_)
                | Tag::ExportAssets(_)
                | Tag::ScriptLimits { .. } => (),
                Tag::DoAbc(_) | Tag::DoAbc2(_) | Tag::SymbolClass(_) | Tag::ProductInfo(_) => (),
                Tag::FrameLabel(f) => {
                    self.labels
                        .entry(owner)
                        .or_default()
                        .insert(text::string(f.label, self.version), frames.len());
                }
                Tag::SetBackgroundColor(c) => self.background = Some(vector::rgba(*c)),
                Tag::DefineShape(s) => {
                    let draws = vector::shape(
                        &s.shape,
                        (&s.styles.fill_styles, &s.styles.line_styles),
                        None,
                    );
                    if let Some(parts) =
                        resource(&mut self.warnings, ["图形", "shape"], s.id, draws)
                    {
                        self.shapes.insert(s.id, parts);
                    }
                }
                Tag::DefineMorphShape(s) => {
                    let draws = vector::shape(
                        &s.start.shape,
                        (&s.start.fill_styles, &s.start.line_styles),
                        Some(&s.end),
                    );
                    if let Some(parts) =
                        resource(&mut self.warnings, ["变形图形", "morph shape"], s.id, draws)
                    {
                        self.shapes.insert(s.id, parts);
                    }
                }
                Tag::DefineSprite(s) => {
                    let (child, stream) =
                        self.timeline(&s.tags, s.num_frames, s.id, nesting + 1)?;
                    if !stream.is_null() {
                        self.streams.insert(s.id, stream);
                    }
                    self.clips.insert(s.id, Value::Array(child));
                }
                Tag::DefineButton(b) | Tag::DefineButton2(b) => {
                    let mut parts = vec![];
                    for r in &b.records {
                        parts.push(json!([
                            r.depth,
                            r.id,
                            vector::matrix(r.matrix),
                            vector::transform(r.color_transform),
                            r.states.bits()
                        ]));
                    }
                    parts.sort_by_key(|row| row[0].as_u64());
                    let mut events = vec![];
                    for a in &b.actions {
                        let flags = a.conditions.bits();
                        if flags & !0xf != 0 {
                            warn(
                                &mut self.warnings,
                                bilingual!(
                                    "按钮 {} 忽略不支持的事件 {flags:#x}",
                                    "Button {}: ignoring unsupported event {flags:#x}",
                                    b.id
                                ),
                            );
                        }
                        if flags & 0xf != 0 {
                            events.push(json!([
                                flags & 0xf,
                                self.script(
                                    a.action_data,
                                    bilingual!("按钮 {}", "Button {}", b.id)
                                )
                            ]));
                        }
                    }
                    self.buttons
                        .insert(b.id, json!({"parts":parts,"events":events}));
                }
                Tag::DefineButtonSound(b) => {
                    let event = |s: &Option<swf::ButtonSound>| {
                        s.as_ref().map(|(id, info)| sound::cue(*id, info))
                    };
                    let Some(button) = self.buttons.get_mut(&b.id) else {
                        warn(
                            &mut self.warnings,
                            bilingual!(
                                "按钮 {} 未定义，忽略按钮音效",
                                "Button {} is undefined. Ignoring button sounds",
                                b.id
                            ),
                        );
                        continue;
                    };
                    button["audio"] = json!({"1":event(&b.up_to_over_sound),"2":event(&b.over_to_up_sound),
                        "4":event(&b.over_to_down_sound),"8":event(&b.down_to_over_sound)});
                }
                Tag::PlaceObject(p) => {
                    ensure!(
                        p.clip_actions.is_none() && p.filters.is_none() && p.blend_mode.is_none(),
                        "clip actions, filters or custom blending not implemented"
                    );
                    let born = frames.len();
                    let d = p.depth;
                    let mut entry = match p.action {
                        PlaceObjectAction::Place(id) => Instance {
                            id,
                            born,
                            ..Default::default()
                        },
                        PlaceObjectAction::Replace(id) => Instance {
                            id,
                            born,
                            ..display.get(&d).copied().unwrap_or_else(|| {
                                warn(
                                    &mut self.warnings,
                                    bilingual!(
                                        "时间轴 {owner} 第 {} 帧替换空深度 {d}，按新对象放置",
                                        "Timeline {owner}, frame {}: nothing to replace at depth {d}. Placing a new object",
                                        born + 1
                                    ),
                                );
                                Instance::default()
                            })
                        },
                        PlaceObjectAction::Modify => {
                            let Some(&old) = display.get(&d) else {
                                warn(
                                    &mut self.warnings,
                                    bilingual!(
                                        "时间轴 {owner} 第 {} 帧忽略空深度 {d} 的修改",
                                        "Timeline {owner}, frame {}: ignoring a change at empty depth {d}",
                                        born + 1
                                    ),
                                );
                                continue;
                            };
                            old
                        }
                    };
                    if let Some(v) = p.matrix {
                        entry.matrix = v
                    }
                    if let Some(v) = p.color_transform {
                        entry.color = v
                    }
                    if let Some(v) = p.ratio {
                        entry.ratio = v
                    }
                    if let Some(v) = p.clip_depth {
                        entry.mask = v
                    }
                    if let Some(name) = p.name {
                        self.names.entry(owner).or_default().insert(
                            format!("{}.{}.{}", d, entry.id, entry.born),
                            text::string(name, self.version),
                        );
                    }
                    display.insert(d, entry);
                    edits.push(entry.export(d));
                }
                Tag::RemoveObject(p) => {
                    display.remove(&p.depth);
                    edits.push(json!([p.depth]));
                }
                Tag::DefineSound(s) => {
                    if let Some(item) = resource(
                        &mut self.warnings,
                        ["声音", "sound"],
                        s.id,
                        sound::sample(s),
                    ) {
                        self.sounds.insert(s.id, item);
                    }
                }
                Tag::SoundStreamHead(h) | Tag::SoundStreamHead2(h) => {
                    if let Some(stream) = &mut track {
                        if let Err(e) = stream.header(h.stream_format.clone()) {
                            warn(
                                &mut self.warnings,
                                bilingual!(
                                    "时间轴 {owner} 跳过流式声音，{e}",
                                    "Timeline {owner}: skipping streaming audio: {e}"
                                ),
                            );
                            track = None;
                        }
                    }
                }
                Tag::SoundStreamBlock(data) => {
                    if let Some(stream) = &mut track {
                        if let Err(e) = stream.block(frames.len(), data) {
                            warn(
                                &mut self.warnings,
                                bilingual!(
                                    "时间轴 {owner} 第 {} 帧流式声音异常，停用该音轨，{e}",
                                    "Timeline {owner}, frame {}: disabled a damaged streaming audio track: {e}",
                                    frames.len() + 1
                                ),
                            );
                            track = None;
                        }
                    }
                }
                Tag::StartSound(s) => cues.push(sound::cue(s.id, &s.sound_info)),
                Tag::DoAction(data) => commands.extend(self.script(
                    data,
                    bilingual!(
                        "时间轴 {owner} 第 {} 帧",
                        "Timeline {owner}, frame {}",
                        frames.len() + 1
                    ),
                )),
                Tag::ShowFrame => {
                    frames.push(Value::Array(vec![
                        Value::Array(std::mem::take(&mut edits)),
                        Value::Array(std::mem::take(&mut cues)),
                        Value::Array(std::mem::take(&mut commands)),
                    ]));
                }
                Tag::End | Tag::Metadata(_) | Tag::FileAttributes(_) | Tag::Protect(_) => (),
                other => bail!(
                    "unsupported tag {}",
                    format!("{other:?}")
                        .split(['(', ' ', '{'])
                        .next()
                        .unwrap_or("unknown")
                ),
            }
        }
        ensure!(
            !frames.is_empty() && frames.len() == num_frames as usize,
            "frame count mismatch"
        );
        let audio = track
            .and_then(|s| {
                resource(
                    &mut self.warnings,
                    ["流式音轨", "streaming audio track"],
                    owner,
                    s.export(),
                )
            })
            .unwrap_or(Value::Null);
        Ok((frames, audio))
    }
}

pub fn compile(file: &swf::Swf) -> Result<Value> {
    let header = &file.header;
    let mut lib = Library {
        version: header.version(),
        ..Default::default()
    };
    let stage = header.stage_size();
    let (w, h) = (stage.width().to_pixels(), stage.height().to_pixels());
    let fps = header.frame_rate().to_f64();
    ensure!(
        w > 0. && h > 0. && w <= 16384. && h <= 16384. && fps > 0.,
        "invalid stage size or frame rate"
    );
    let (frames, track) = lib.timeline(&file.tags, header.num_frames(), 0, 0)?;
    lib.validate(&frames);
    let mut result = json!({"width":w,"height":h,"origin":[stage.x_min.get(),stage.y_min.get()],
        "fps":fps,"background":lib.background.unwrap_or([255;4]),"shapes":lib.shapes,
        "buttons":lib.buttons,"clips":lib.clips,"sounds":lib.sounds,"track":track,"timeline":frames});
    let mut as3_warnings = Vec::new();
    if let Some(mut vm) = crate::avm2::compile(&file.tags, &mut as3_warnings)? {
        vm["names"] = json!(lib.names);
        result["avm2"] = vm;
    }
    for msg in as3_warnings {
        warn(&mut lib.warnings, msg);
    }
    let Warnings { zh, en } = lib.warnings;
    for warning in if swf_input::cli::english() { &en } else { &zh } {
        swf_input::cli::warn(warning);
    }
    if !zh.is_empty() {
        result["warnings"] = json!(zh);
        result["warningsEn"] = json!(en);
    }
    if !lib.images.is_empty() {
        result["images"] = json!(lib.images)
    }
    if !lib.fonts.is_empty() {
        result["fonts"] = json!(lib.fonts)
    }
    if !lib.text.is_empty() {
        result["text"] = json!(lib.text)
    }
    if !lib.fields.is_empty() {
        result["fields"] = json!(lib.fields)
    }
    if !lib.streams.is_empty() {
        result["streams"] = json!(lib.streams)
    }
    if !lib.labels.is_empty() {
        result["labels"] = json!(lib.labels)
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn broken_audio_and_action_do_not_cancel_other_tags() {
        let mut lib = Library {
            version: 8,
            ..Default::default()
        };
        let tags = [
            Tag::SoundStreamBlock(&[1]),
            Tag::DoAction(&[8, 0]),
            Tag::DoAction(&[7, 0]),
            Tag::ShowFrame,
        ];
        let (frames, track) = lib.timeline(&tags, 1, 0, 0).unwrap();
        assert_eq!(frames[0][2], json!(["stop"]));
        assert!(track.is_null());
        let log = lib.warnings.zh.join("\n");
        assert!(log.contains("流式声音") && log.contains("AVM1"), "{log}");
        assert!(lib.timeline(&tags, 2, 0, 0).is_err());
        assert!(lib.timeline(&tags, 1, 0, 32).is_err());
    }

    #[test]
    fn load_guard_keeps_skip_count_and_zero_based_index() {
        assert_eq!(
            actions(&[138, 3, 0, 200, 0, 2, 129, 2, 0, 97, 0, 6, 0], 4).unwrap(),
            [json!({"program":[{"wait":200,"skip":2},{"frame":97},"play"]})]
        );
        assert!(actions(&[129, 2, 0, 1], 4).is_err());
        assert!(actions(&[0xff, 0, 0], 4).is_err());
    }
}
