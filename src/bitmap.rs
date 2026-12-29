//! Decode Flash bitmap tags into bounded, standalone PNGs. The browser never
//! sees the source image container, its metadata, or the separate alpha plane.
use anyhow::{bail, ensure, Context, Result};
use base64::{engine::general_purpose::STANDARD, Engine};
use flate2::read::ZlibDecoder;
use image::{ImageFormat, ImageReader, Limits, RgbaImage};
use std::io::{Cursor, Read};
use swf::{BitmapFormat, DefineBitsLossless};

const MAX_PIXELS: usize = 16 * 1024 * 1024;

fn inflate(data: &[u8], len: usize) -> Result<Vec<u8>> {
    let mut out = Vec::with_capacity(len);
    ZlibDecoder::new(data)
        .take(len as u64 + 1)
        .read_to_end(&mut out)?;
    ensure!(
        out.len() == len,
        "expected {len} bitmap bytes, got {}",
        out.len()
    );
    Ok(out)
}

fn size(w: u32, h: u32) -> Result<usize> {
    let n = u64::from(w) * u64::from(h);
    ensure!(
        n > 0 && n <= MAX_PIXELS as u64 && w <= 16384 && h <= 16384,
        "invalid or oversized bitmap {w} x {h}"
    );
    Ok(n as usize)
}

pub fn png(img: RgbaImage) -> Result<String> {
    let mut bytes = Cursor::new(Vec::new());
    img.write_to(&mut bytes, ImageFormat::Png)?;
    Ok(STANDARD.encode(bytes.into_inner()))
}

pub fn lossless(b: &DefineBitsLossless) -> Result<RgbaImage> {
    let (w, h) = (b.width as usize, b.height as usize);
    let pixels = size(b.width.into(), b.height.into())?;
    let alpha = b.version == 2;
    let channels = if alpha { 4 } else { 3 };
    let (palette, bpp) = match b.format {
        BitmapFormat::ColorMap8 { num_colors } => ((num_colors as usize + 1) * channels, 1),
        BitmapFormat::Rgb15 => (0, 2),
        BitmapFormat::Rgb32 => (0, 4),
    };
    let stride = (w * bpp + 3) & !3;
    let raw = inflate(&b.data, palette + stride * h)?;
    let (table, rows) = raw.split_at(palette);
    let mut result = Vec::with_capacity(pixels * 4);
    for row in rows.chunks_exact(stride) {
        for p in row[..w * bpp].chunks_exact(bpp) {
            let rgba = match b.format {
                BitmapFormat::ColorMap8 { .. } => {
                    let idx = p[0] as usize * channels;
                    let c = table
                        .get(idx..idx + channels)
                        .context("invalid palette index")?;
                    [c[0], c[1], c[2], if alpha { c[3] } else { 255 }]
                }
                BitmapFormat::Rgb15 => {
                    let v = u16::from_be_bytes([p[0], p[1]]);
                    let expand = |n: u16| ((n & 31) * 255 / 31) as u8;
                    [expand(v >> 10), expand(v >> 5), expand(v), 255]
                }
                BitmapFormat::Rgb32 => {
                    let a = if alpha { p[0] } else { 255 };
                    // Direct ARGB is premultiplied, PNG carries straight RGBA.
                    let recover = |x: u8| {
                        if a == 0 {
                            0
                        } else {
                            ((x as u32 * 255 + a as u32 / 2) / a as u32).min(255) as u8
                        }
                    };
                    [recover(p[1]), recover(p[2]), recover(p[3]), a]
                }
            };
            result.extend_from_slice(&rgba);
        }
    }
    RgbaImage::from_raw(w as u32, h as u32, result).context("invalid image geometry")
}

pub fn encoded(data: &[u8], tables: &[u8], alpha: &[u8]) -> Result<RgbaImage> {
    let mut bytes = Vec::new();
    if !tables.is_empty() {
        bytes.extend_from_slice(tables.strip_suffix(&[0xff, 0xd9]).unwrap_or(tables));
        bytes.extend_from_slice(data.strip_prefix(&[0xff, 0xd8]).unwrap_or(data));
    } else {
        bytes.extend_from_slice(data);
    }
    // Historic encoders inserted an extra EOI/SOI pair before the frame.
    if bytes.starts_with(&[0xff, 0xd9, 0xff, 0xd8]) {
        bytes.drain(..4);
        if !bytes.starts_with(&[0xff, 0xd8]) {
            bytes.splice(..0, [0xff, 0xd8]);
        }
    }
    if bytes.starts_with(&[0xff, 0xd8]) {
        if let Some(i) = bytes.windows(4).position(|s| s == [0xff, 0xd9, 0xff, 0xd8]) {
            bytes.drain(i..i + 4);
        }
    }
    let format = image::guess_format(&bytes)?;
    if !matches!(
        format,
        ImageFormat::Jpeg | ImageFormat::Png | ImageFormat::Gif
    ) {
        bail!("unsupported embedded bitmap format")
    }
    let (width, height) =
        ImageReader::with_format(Cursor::new(&bytes), format).into_dimensions()?;
    let pixels = size(width, height)?;
    let mut reader = ImageReader::with_format(Cursor::new(&bytes), format);
    let mut limits = Limits::default();
    limits.max_alloc = Some(128 * 1024 * 1024);
    reader.limits(limits);
    let mut image = reader.decode()?.into_rgba8();
    if !alpha.is_empty() {
        let plane = inflate(alpha, pixels)?;
        for (pixel, a) in image.pixels_mut().zip(plane) {
            pixel[3] = a
        }
    }
    Ok(image)
}

#[cfg(test)]
mod tests {
    use super::*;
    use flate2::{write::ZlibEncoder, Compression};
    use std::{borrow::Cow, io::Write};
    fn packed(raw: &[u8]) -> Vec<u8> {
        let mut z = ZlibEncoder::new(Vec::new(), Compression::fast());
        z.write_all(raw).unwrap();
        z.finish().unwrap()
    }
    fn sample(version: u8, format: BitmapFormat, raw: &[u8]) -> Result<Vec<u8>> {
        Ok(lossless(&DefineBitsLossless {
            version,
            id: 1,
            format,
            width: 1,
            height: 2,
            data: Cow::Owned(packed(raw)),
        })?
        .into_raw())
    }
    #[test]
    fn decodes_padded_rows_and_unpremultiplies_argb() {
        assert_eq!(
            sample(1, BitmapFormat::Rgb15, &[124, 0, 0, 0, 0, 31, 0, 0]).unwrap(),
            [255, 0, 0, 255, 0, 0, 255, 255]
        );
        assert_eq!(
            sample(
                2,
                BitmapFormat::ColorMap8 { num_colors: 1 },
                &[10, 20, 30, 255, 1, 2, 3, 128, 1, 0, 0, 0, 0, 0, 0, 0]
            )
            .unwrap(),
            [1, 2, 3, 128, 10, 20, 30, 255]
        );
        assert_eq!(
            sample(2, BitmapFormat::Rgb32, &[128, 64, 0, 128, 0, 0, 0, 0]).unwrap(),
            [128, 0, 255, 128, 0, 0, 0, 0]
        );
        assert!(sample(2, BitmapFormat::Rgb32, &[0; 9]).is_err());
        assert!(sample(1, BitmapFormat::ColorMap8 { num_colors: 0 }, &[1; 11]).is_err());
    }

    #[test]
    fn jpeg_tables_and_alpha_plane() {
        let mut jpg = Vec::new();
        image::codecs::jpeg::JpegEncoder::new(&mut jpg)
            .encode(&[132, 12, 67], 1, 1, image::ExtendedColorType::Rgb8)
            .unwrap();
        let pivot = jpg.windows(2).position(|p| p == [255, 192]).unwrap();
        let (prefix, body) = jpg.split_at(pivot);
        let tables = [prefix, &[255, 217]].concat();
        let scan = [&[255, 216][..], body].concat();
        let image = encoded(&scan, &tables, &packed(&[100])).unwrap();
        assert_eq!(image.get_pixel(0, 0)[3], 100);
        let old_jpeg = [&[255, 217, 255, 216][..], &jpg].concat();
        assert_eq!(
            encoded(&old_jpeg, &[], &[]).unwrap(),
            encoded(&jpg, &[], &[]).unwrap()
        );
        assert!(encoded(&jpg, &[], &packed(&[0, 0])).is_err());
    }

    #[test]
    fn png_preserves_alpha_without_passing_through_trailing_data() {
        let pixels = RgbaImage::from_raw(1, 1, vec![4, 8, 16, 128]).unwrap();
        let original = png(pixels.clone()).unwrap();
        let mut bytes = STANDARD.decode(&original).unwrap();
        bytes.extend_from_slice(b"unused data after IEND");
        let decoded = encoded(&bytes, &[], &[]).unwrap();
        assert_eq!(decoded, pixels);
        assert_eq!(png(decoded).unwrap(), original);
        assert!(encoded(b"FWS", &[], &[]).is_err());
    }
}
