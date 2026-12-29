use crate::cli::tr;
use anyhow::{bail, ensure, Result};
use std::fs::{FileTimes, Metadata};
use std::io::{BufReader, Cursor, Read, Seek, SeekFrom};
use std::ops::Range;
#[cfg(windows)]
use std::os::windows::fs::FileTimesExt;

pub mod cli;

pub const LIMIT: usize = 128 * 1024 * 1024;

pub fn source_times(metadata: &Metadata) -> std::io::Result<FileTimes> {
    let times = FileTimes::new().set_modified(metadata.modified()?);
    #[cfg(windows)]
    let times = times.set_created(metadata.created()?);
    Ok(times)
}

// The footer locates the payload start. An uncompressed movie may end
// before the footer if the projector included extra data in its byte count.
pub fn projector_range(file: &mut (impl Read + Seek)) -> Result<Range<u64>> {
    let len = file.seek(SeekFrom::End(0))?;
    ensure!(
        len >= 64 + 24 + 8 + 8,
        tr(
            "文件过短，无法识别 Windows Projector",
            "File is too short to be a Windows Projector"
        )
    );
    file.rewind()?;
    let mut dos = [0; 64];
    file.read_exact(&mut dos)?;
    ensure!(
        dos.starts_with(b"MZ"),
        tr("缺少 Windows EXE 文件头", "Missing Windows EXE header")
    );
    let pe = u32::from_le_bytes(dos[60..].try_into()?) as u64;
    let end = len - 8;
    file.seek(SeekFrom::Start(end))?;
    let mut footer = [0; 8];
    file.read_exact(&mut footer)?;
    ensure!(
        footer[..4] == [0x56, 0x34, 0x12, 0xfa],
        tr(
            "未找到标准 Windows Projector 尾标",
            "Standard Windows Projector footer not found"
        )
    );
    let size = u32::from_le_bytes(footer[4..].try_into()?) as u64;
    ensure!(
        size >= 8 && size <= end,
        tr("内嵌 SWF 长度无效", "Invalid embedded SWF length")
    );
    let start = end - size;
    ensure!(
        pe >= 64 && pe + 24 <= start,
        tr("PE 文件头位置无效", "Invalid PE header offset")
    );
    file.seek(SeekFrom::Start(pe))?;
    let mut signature = [0; 4];
    file.read_exact(&mut signature)?;
    ensure!(
        &signature == b"PE\0\0",
        tr("PE 签名无效", "Invalid PE signature")
    );
    file.seek(SeekFrom::Start(start))?;
    let mut header = [0; 8];
    file.read_exact(&mut header)?;
    let movie_len = stored_movie_len(&header, size)?;
    if movie_len < size {
        verify_fws_end(file, movie_len)?;
        cli::warn(tr_format!(
            "已核实 FWS 结束标签，跳过 Projector 中的 {} 字节尾随数据",
            "Verified the FWS End tag and skipped {} trailing bytes in the Projector",
            size - movie_len
        ));
    }
    Ok(start..start + movie_len)
}

fn stored_movie_len(header: &[u8], available: u64) -> Result<u64> {
    let declared = u32::from_le_bytes(header[4..8].try_into()?) as u64;
    ensure!(
        declared > 8 && header[3] != 0,
        tr(
            "SWF 版本或声明长度无效",
            "Invalid SWF version or declared length"
        )
    );
    match &header[..3] {
        b"FWS" => {
            ensure!(
                declared <= available,
                tr(
                    "SWF 文件长度与声明不一致",
                    "SWF length does not match the declared length"
                )
            );
            return Ok(declared);
        }
        b"CWS" => ensure!(available > 8, tr("缺少 zlib 压缩数据", "Missing zlib data")),
        b"ZWS" => ensure!(
            available > 17,
            tr("缺少 LZMA 压缩数据", "Missing LZMA data")
        ),
        _ => bail!(tr("未找到 SWF 文件头", "SWF header not found")),
    }
    Ok(available)
}

// Called just after the 8-byte FWS header, only for conflicting lengths.
// Walk top-level tag boundaries: zero bytes inside media or a nested sprite
// are not evidence of End. Skip bodies without buffering the whole movie.
fn verify_fws_end(file: &mut (impl Read + Seek), declared: u64) -> Result<()> {
    let mut reader = BufReader::new(file);
    let mut first = [0];
    reader.read_exact(&mut first)?;
    let rect_bytes = (5 + 4 * u64::from(first[0] >> 3)).div_ceil(8);
    let mut pos = 8 + rect_bytes + 4; // RECT, frame rate and frame count
    ensure!(
        pos + 2 <= declared,
        tr(
            "FWS 声明长度不足以容纳帧信息和结束标签",
            "Declared FWS length leaves no room for frame information and the End tag"
        )
    );
    reader.seek_relative((rect_bytes - 1 + 2) as i64)?;
    let mut word = [0; 2];
    reader.read_exact(&mut word)?;
    let mut frames_left = u16::from_le_bytes(word);
    ensure!(
        frames_left > 0,
        tr(
            "FWS 声明帧数为零，无法确认结束位置",
            "Cannot verify the end of an FWS file with zero declared frames"
        )
    );

    while pos + 2 <= declared {
        reader.read_exact(&mut word)?;
        pos += 2;
        let tag = u16::from_le_bytes(word);
        let mut len = u64::from(tag & 63);
        if len == 63 {
            ensure!(
                pos + 4 <= declared,
                tr(
                    "FWS 长标签头超出声明长度",
                    "FWS long tag header exceeds the declared length"
                )
            );
            let mut long = [0; 4];
            reader.read_exact(&mut long)?;
            pos += 4;
            len = u64::from(u32::from_le_bytes(long));
        }
        ensure!(
            pos + len <= declared,
            tr(
                "FWS 标签超出声明长度",
                "FWS tag exceeds the declared length"
            )
        );
        match tag >> 6 {
            0 => {
                ensure!(
                    len == 0 && pos == declared,
                    tr(
                        "FWS 结束标签与声明长度不符",
                        "FWS End tag does not match the declared length"
                    )
                );
                ensure!(
                    frames_left == 0,
                    tr(
                        "FWS 帧数与声明不符",
                        "FWS frame count does not match the declared count"
                    )
                );
                return Ok(());
            }
            1 => {
                ensure!(
                    len == 0 && frames_left > 0,
                    tr(
                        "FWS 显示帧标签与声明不符",
                        "Invalid or unexpected FWS ShowFrame tag"
                    )
                );
                frames_left -= 1;
            }
            _ => reader.seek_relative(len as i64)?,
        }
        pos += len;
    }
    bail!(tr(
        "FWS 声明长度内缺少结束标签",
        "No End tag within the declared FWS length"
    ))
}

pub fn movie(data: &[u8]) -> Result<&[u8]> {
    ensure!(
        data.len() >= 8,
        tr(
            "文件过短，无法识别 SWF 或 Windows Projector",
            "File is too short to be an SWF or Windows Projector"
        )
    );
    ensure!(
        data.len() <= LIMIT,
        tr("输入文件超过 128 MiB", "Input file exceeds 128 MiB")
    );
    let swf = if data.starts_with(b"MZ") {
        let range = projector_range(&mut Cursor::new(data))?;
        &data[range.start as usize..range.end as usize]
    } else {
        let size = data.len() as u64;
        ensure!(
            stored_movie_len(data, size)? == size,
            tr(
                "SWF 文件长度与声明不一致",
                "SWF length does not match the declared length"
            )
        );
        data
    };
    let declared = u32::from_le_bytes(swf[4..8].try_into()?) as usize;
    ensure!(
        (8..=LIMIT).contains(&declared),
        tr(
            "SWF 声明的解压长度无效或超过 128 MiB",
            "Declared uncompressed SWF size is invalid or exceeds 128 MiB"
        )
    );
    Ok(swf)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rejects_invalid_files() {
        assert!(movie(b"FWS").is_err());
        assert!(movie(b"FWS\x04\x09\0\0\0").is_err());
        let mut fake = [0u8; 128];
        fake[..2].copy_from_slice(b"MZ");
        fake[120..].copy_from_slice(b"\x56\x34\x12\xfa\xff\xff\xff\xff");
        assert!(movie(&fake).is_err());
    }
}
