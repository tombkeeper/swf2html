//! Reconstruct contours in the original integer twip grid. A shared edge
//! contributes to its two fills in opposite directions.
use anyhow::{ensure, Context, Result};
use serde_json::{json, Value};
use std::collections::{BTreeMap, VecDeque};
use swf::{Color, ColorTransform, FillStyle, LineStyle, Matrix, ShapeRecord};

pub fn rgba(c: Color) -> [u8; 4] {
    [c.r, c.g, c.b, c.a]
}

pub fn matrix(m: Matrix) -> [f64; 6] {
    [
        m.a.to_f64(),
        m.b.to_f64(),
        m.c.to_f64(),
        m.d.to_f64(),
        m.tx.get() as f64,
        m.ty.get() as f64,
    ]
}

pub fn transform(c: ColorTransform) -> [i16; 8] {
    [
        c.r_multiply.get(),
        c.g_multiply.get(),
        c.b_multiply.get(),
        c.a_multiply.get(),
        c.r_add,
        c.g_add,
        c.b_add,
        c.a_add,
    ]
}

fn paint(style: &FillStyle) -> Result<Value> {
    let (g, radial, focus) = match style {
        FillStyle::Color(c) => return Ok(json!(rgba(*c))),
        FillStyle::LinearGradient(g) => (g, false, 0.0),
        FillStyle::RadialGradient(g) => (g, true, 0.0),
        FillStyle::FocalGradient {
            gradient,
            focal_point,
        } => (gradient, true, focal_point.to_f64()),
        FillStyle::Bitmap {
            id,
            matrix: m,
            is_smoothed,
            is_repeating,
        } => {
            return Ok(
                json!({"bitmap":id,"matrix":matrix(*m),"smooth":is_smoothed,"repeat":is_repeating}),
            )
        }
    };
    let stops: Vec<_> = g
        .records
        .iter()
        .map(|r| json!([r.ratio, rgba(r.color)]))
        .collect();
    Ok(json!({"radial":radial,"focus":focus,"matrix":matrix(g.matrix),"stops":stops}))
}

type Point = [i32; 2];
#[derive(Clone, Copy)]
struct Edge {
    from: Point,
    control: Option<Point>,
    to: Point,
}

fn edges(records: &[ShapeRecord]) -> Result<Vec<Edge>> {
    let mut at = [0_i32; 2];
    let mut output = Vec::new();
    let add = |p: Point, d: &swf::PointDelta<swf::Twips>| -> Result<Point> {
        Ok([
            p[0].checked_add(d.dx.get())
                .context("coordinate overflow")?,
            p[1].checked_add(d.dy.get())
                .context("coordinate overflow")?,
        ])
    };
    for r in records {
        let from = at;
        let mut control = None;
        match r {
            ShapeRecord::StyleChange(s) => {
                if let Some(p) = s.move_to {
                    at = [p.x.get(), p.y.get()]
                }
                continue;
            }
            ShapeRecord::StraightEdge { delta } => at = add(at, delta)?,
            ShapeRecord::CurvedEdge {
                control_delta,
                anchor_delta,
            } => {
                let mid = add(at, control_delta)?;
                control = Some(mid);
                at = add(mid, anchor_delta)?;
            }
        }
        output.push(Edge {
            from,
            control,
            to: at,
        });
    }
    Ok(output)
}

#[derive(Clone, Copy)]
struct Segment {
    a: Edge,
    b: Edge,
}

impl Segment {
    fn reverse(mut self) -> Self {
        for edge in [&mut self.a, &mut self.b] {
            std::mem::swap(&mut edge.from, &mut edge.to)
        }
        self
    }
}

// One flattened path per paint. When a morph changes a straight segment to a
// curve, promote the straight segment to a quadratic with a midpoint control.
fn path(segments: &[Segment], stroke: bool, morph: bool) -> (Vec<i32>, Option<Vec<i32>>) {
    let mut buckets: BTreeMap<Point, VecDeque<usize>> = BTreeMap::new();
    for (i, s) in segments.iter().enumerate() {
        buckets.entry(s.a.from).or_default().push_back(i)
    }
    let mut seen = vec![false; segments.len()];
    let (mut a, mut b) = (vec![], vec![]);
    for first in 0..segments.len() {
        if seen[first] {
            continue;
        }
        let start = segments[first];
        a.extend([0, start.a.from[0], start.a.from[1]]);
        b.extend([0, start.b.from[0], start.b.from[1]]);
        let mut i = first;
        loop {
            seen[i] = true;
            let s = segments[i];
            let curve = s.a.control.is_some() || s.b.control.is_some();
            for (data, e) in [(&mut a, s.a), (&mut b, s.b)] {
                if curve {
                    let mid = e.control.unwrap_or_else(|| {
                        [0, 1].map(|j| ((e.from[j] as i64 + e.to[j] as i64) / 2) as i32)
                    });
                    data.extend([2, mid[0], mid[1]]);
                } else {
                    data.push(1)
                }
                data.extend(e.to);
            }
            if s.a.to == start.a.from && (!morph || s.b.to == start.b.from) {
                a.push(3);
                b.push(3);
                break;
            }
            if stroke {
                if i + 1 >= segments.len() || segments[i + 1].a.from != s.a.to {
                    break;
                }
                i += 1;
            } else {
                let next = buckets.get_mut(&s.a.to).and_then(|queue| {
                    while let Some(j) = queue.pop_front() {
                        if !seen[j] {
                            return Some(j);
                        }
                    }
                    None
                });
                if let Some(next) = next {
                    i = next
                } else {
                    break;
                }
            }
        }
    }
    (a, morph.then_some(b))
}

// Font shapes have an implicit fill. Keep their contour order, including
// counters, and let the text record supply the paint and size at each use.
pub fn glyph(records: &[ShapeRecord]) -> Result<Vec<i32>> {
    let segments: Vec<_> = edges(records)?
        .into_iter()
        .map(|e| Segment { a: e, b: e })
        .collect();
    Ok(path(&segments, true, false).0)
}

type Styles<'a> = (&'a [FillStyle], &'a [LineStyle]);
fn style((fills, lines): Styles, line: bool, index: u32) -> Result<(Value, Option<i32>)> {
    let idx = index as usize - 1;
    if line {
        let s = lines.get(idx).context("missing stroke")?;
        Ok((paint(s.fill_style())?, Some(s.width().get())))
    } else {
        Ok((paint(fills.get(idx).context("missing fill")?)?, None))
    }
}

pub fn shape(
    records: &[ShapeRecord],
    styles: Styles,
    end: Option<&swf::MorphShape>,
) -> Result<Value> {
    let start_edges = edges(records)?;
    let end_edges = end.map(|m| edges(&m.shape)).transpose()?;
    if let Some(ref target) = end_edges {
        ensure!(target.len() == start_edges.len(), "morph edge mismatch")
    }
    let mut layers = vec![styles];
    // Layer, stroke, style index. Each new style table starts a new paint layer.
    let mut groups: BTreeMap<(usize, bool, u32), Vec<Segment>> = BTreeMap::new();
    let mut active = [(0_usize, 0_u32); 3];
    let mut n = 0;
    for record in records {
        if let ShapeRecord::StyleChange(change) = record {
            for (slot, val) in
                active
                    .iter_mut()
                    .zip([change.fill_style_0, change.fill_style_1, change.line_style])
            {
                if let Some(index) = val {
                    *slot = (layers.len() - 1, index)
                }
            }
            if let Some(table) = &change.new_styles {
                layers.push((&table.fill_styles, &table.line_styles));
            }
        } else {
            let a = start_edges[n];
            let seg = Segment {
                a,
                b: end_edges.as_ref().map_or(a, |v| v[n]),
            };
            for (which, &(layer, index)) in active.iter().enumerate() {
                if index != 0 {
                    groups
                        .entry((layer, which == 2, index))
                        .or_default()
                        .push(if which == 0 { seg.reverse() } else { seg });
                }
            }
            n += 1;
        }
    }
    let mut out = vec![];
    for ((layer, line, index), group) in groups {
        let (a, b) = path(&group, line, end.is_some());
        let (color, width) = style(layers[layer], line, index)?;
        let mut draw = json!({"path":a,"paint":color,"width":width});
        if let Some(m) = end {
            let (color2, width2) = style((&m.fill_styles, &m.line_styles), line, index)?;
            draw["target"] = json!({"path":b,"paint":color2,"width":width2});
        }
        out.push(draw);
    }
    Ok(Value::Array(out))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rejoins_out_of_order_fill_edges() {
        let edge = |from, to| {
            let a = Edge {
                from,
                to,
                control: None,
            };
            Segment { a, b: a }
        };
        let triangle = [
            edge([0, 0], [1, 0]),
            edge([0, 1], [0, 0]),
            edge([1, 0], [0, 1]),
        ];
        assert_eq!(
            path(&triangle, false, false).0,
            [0, 0, 0, 1, 1, 0, 1, 0, 1, 1, 0, 0, 3]
        );
    }
}
