use crate::vector::{glyph, matrix, rgba};
use anyhow::{Context, Result};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use swf::{Color, EditText, Font, Font4, FontFlag, FontInfo, FontInfoFlag, FontV1, SwfStr, Text};
use ttf_parser::{cff, Face, GlyphId, OutlineBuilder};

pub fn string(s: &SwfStr, version: u8) -> String {
    s.to_str_lossy(SwfStr::encoding_for_version(version))
        .trim_end_matches('\0')
        .to_string()
}

pub fn classic(f: &FontV1) -> Result<Value> {
    let glyphs = f
        .glyphs
        .iter()
        .map(|r| glyph(r))
        .collect::<Result<Vec<_>>>()?;
    Ok(json!({"em":1024,"name":"","glyphs":glyphs,"codes":{},"advances":[]}))
}

pub fn info(font: &mut Value, f: &FontInfo, version: u8) {
    font["name"] = json!(string(f.name, version));
    font["bold"] = json!(f.flags.contains(FontInfoFlag::IS_BOLD));
    font["italic"] = json!(f.flags.contains(FontInfoFlag::IS_ITALIC));
    for (idx, c) in f.code_table.iter().enumerate() {
        font["codes"][c.to_string()] = json!(idx);
    }
}

pub fn embedded(f: &Font, version: u8) -> Result<Value> {
    let mut codes = BTreeMap::new();
    let mut glyphs = vec![];
    let mut advances = vec![];
    for (idx, g) in f.glyphs.iter().enumerate() {
        codes.insert(g.code, idx);
        glyphs.push(glyph(&g.shape_records)?);
        if f.layout.is_some() {
            advances.push(g.advance)
        }
    }
    let em = if f.version == 3 { 20480 } else { 1024 };
    let mut font = json!({"name":string(f.name,version),"em":em,"glyphs":glyphs,"codes":codes,
        "advances":advances,"bold":f.flags.contains(FontFlag::IS_BOLD),"italic":f.flags.contains(FontFlag::IS_ITALIC)});
    if let Some(layout) = &f.layout {
        font["ascent"] = json!(layout.ascent);
        font["descent"] = json!(layout.descent);
        font["leading"] = json!(layout.leading);
        let mut kern = BTreeMap::new();
        for k in &layout.kerning {
            kern.insert(
                format!("{},{}", k.left_code, k.right_code),
                k.adjustment.get(),
            );
        }
        font["kerning"] = json!(kern);
    }
    Ok(font)
}

// Convert OpenType/CFF outlines to the same path vocabulary as SWF glyphs.
// OpenType uses a y-up coordinate system and may contain cubic curves.
#[derive(Default)]
struct Pen(Vec<f32>);
impl OutlineBuilder for Pen {
    fn move_to(&mut self, x: f32, y: f32) {
        self.0.extend([0., x, -y])
    }
    fn line_to(&mut self, x: f32, y: f32) {
        self.0.extend([1., x, -y])
    }
    fn quad_to(&mut self, x1: f32, y1: f32, x: f32, y: f32) {
        self.0.extend([2., x1, -y1, x, -y])
    }
    fn curve_to(&mut self, x1: f32, y1: f32, x2: f32, y2: f32, x: f32, y: f32) {
        self.0.extend([4., x1, -y1, x2, -y2, x, -y])
    }
    fn close(&mut self) {
        self.0.push(3.)
    }
}

pub fn opentype(f: &Font4, version: u8) -> Result<Value> {
    let mut font = json!({"name":string(f.name,version),"bold":f.is_bold,"italic":f.is_italic,
        "em":1000,"glyphs":[],"advances":[],"codes":{}});
    let Some(data) = f.data.filter(|b| !b.is_empty()) else {
        return Ok(font);
    };
    let mut glyphs = Vec::new();
    let mut advances = Vec::new();
    let mut codes = BTreeMap::new();
    if let Ok(face) = Face::parse(data, 0) {
        font["em"] = json!(face.units_per_em());
        font["ascent"] = json!(face.ascender());
        font["descent"] = json!(face.descender().unsigned_abs());
        for index in 0..face.number_of_glyphs() {
            let id = GlyphId(index);
            let mut pen = Pen::default();
            face.outline_glyph(id, &mut pen);
            advances.push(face.glyph_hor_advance(id).unwrap_or_default());
            glyphs.push(pen.0);
        }
        if let Some(cmap) = face.tables().cmap {
            for sub in cmap.subtables.into_iter().filter(|sub| sub.is_unicode()) {
                sub.codepoints(|cp| {
                    if let Some(id) = sub.glyph_index(cp) {
                        codes.insert(cp, id.0);
                    }
                });
            }
        }
    } else {
        let table = cff::Table::parse(data).context("invalid DefineFont4 OpenType/CFF")?;
        let scale = table.matrix().sx;
        if scale > 0.0 {
            font["em"] = json!(scale.recip().round())
        }
        for index in 0..table.number_of_glyphs() {
            let id = GlyphId(index);
            let mut pen = Pen::default();
            let _ = table.outline(id, &mut pen);
            advances.push(table.glyph_width(id).unwrap_or_default());
            glyphs.push(pen.0);
        }
        for c in 0..=255u8 {
            if let Some(id) = table.glyph_index(c) {
                codes.insert(c as u32, id.0);
            }
        }
    }
    font["glyphs"] = json!(glyphs);
    font["advances"] = json!(advances);
    font["codes"] = json!(codes);
    Ok(font)
}

pub fn fixed(t: &Text) -> Result<Value> {
    // Offsets and style changes persist across records. Glyph advance is
    // already expressed in twips and must not be scaled a second time.
    let (mut x, mut y, mut height, mut id) = (0_i32, 0, 0, 0);
    let mut color = [0, 0, 0, 255];
    let mut runs = Vec::new();
    for r in &t.records {
        if let Some(v) = r.font_id {
            id = v
        }
        if let Some(v) = r.height {
            height = v.get()
        }
        if let Some(v) = r.x_offset {
            x = v.get()
        }
        if let Some(v) = r.y_offset {
            y = v.get()
        }
        if let Some(v) = r.color {
            color = rgba(v)
        }
        if r.glyphs.is_empty() {
            continue;
        }
        // Validate after collecting fonts so a forward reference and a missing
        // glyph both retain the original advances of all following glyphs.
        let mut positions = Vec::new();
        for g in &r.glyphs {
            positions.push([g.index as i32, x]);
            x = x
                .checked_add(g.advance)
                .context("text coordinate overflow")?;
        }
        runs.push(json!({"font":id,"height":height,"y":y,"color":color,"positions":positions}));
    }
    Ok(json!({"matrix":matrix(t.matrix),"runs":runs}))
}

pub fn field(t: &EditText, version: u8) -> Value {
    let b = t.bounds();
    let l = t.layout().cloned().unwrap_or_default();
    json!({
        "bounds":[b.x_min.get(),b.y_min.get(),b.width().get(),b.height().get()],
        "font":t.font_id(),"family":t.font_class().map(|s|string(s,version)),
        "height":t.height().map_or(240,|h|h.get()),"color":rgba(t.color().copied().unwrap_or(Color::BLACK)),
        "initial":t.initial_text().map(|s|string(s,version)).unwrap_or_default(),"variable":string(t.variable_name(),version),
        "readOnly":t.is_read_only(),"password":t.is_password(),"border":t.has_border(),"wrap":t.is_word_wrap(),
        "multiline":t.is_multiline(),"max":t.max_length(),"html":t.is_html(),"embedded":t.use_outlines(),
        "auto":t.is_auto_size(),"align":l.align as u8,"left":l.left_margin.get(),"right":l.right_margin.get(),
        "indent":l.indent.get(),"leading":l.leading.get()
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn cff_cubic_curve_is_converted_to_y_down() {
        // One glyph. Move to (0,0), cubic through (0,100), (100,100) to (100,0).
        let cff = &[
            1, 0, 4, 1, 0, 1, 1, 1, 2, 65, 0, 1, 1, 1, 3, 160, 17, 0, 0, 0, 0, 0, 1, 1, 1, 12, 139,
            139, 21, 139, 239, 239, 139, 139, 39, 8, 14,
        ];
        let font = Font4 {
            id: 1,
            is_italic: false,
            is_bold: false,
            name: SwfStr::from_utf8_str("Arc"),
            data: Some(cff),
        };
        let v = opentype(&font, 10).unwrap();
        let path = v["glyphs"][0].as_array().unwrap();
        assert_eq!(path[3], 4.0);
        assert_eq!(path[5], -100.0);
        assert_eq!(path[8], 100.0);
    }
}
