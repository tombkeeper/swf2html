use anyhow::{ensure, Context, Result};
use std::{
    fs::{self, File},
    io::{self, Read, Seek, SeekFrom},
    process::ExitCode,
};
use swf_input::{
    cli::{self, tr, Description, Job, Tool},
    tr_format,
};

const TOOL: Tool = Tool {
    name: env!("CARGO_BIN_NAME"),
    extension: "swf",
    zh: Description {
        about: "从标准 Windows Flash Projector 提取原始 SWF",
        existing: "已有 SWF 内容相同则仅同步时间（-T 跳过），内容不同则拒绝覆盖。",
        examples: r#"  .\exe2swf.exe "动画.exe"
  .\exe2swf.exe -T -o "动画原件.swf" "演示.exe"
  .\exe2swf.exe -d "动画" "作品一.exe" "作品二.exe""#,
    },
    en: Description {
        about: "Extract the original SWF from a standard Windows Flash Projector",
        existing: "For identical SWF files, update only timestamps unless -T is set.
  Existing SWF files with different content are never overwritten.",
        examples: r#"  .\exe2swf.exe --lang en "movie.exe"
  .\exe2swf.exe --lang en -T -o "original movie.swf" "demo.exe"
  .\exe2swf.exe --lang en -d "movies" "first.exe" "second.exe""#,
    },
};

fn matching_output(source: &mut File, existing: &mut File, size: u64) -> Result<bool> {
    if existing.metadata()?.len() != size {
        return Ok(false);
    }
    let (mut a, mut b) = ([0; 16384], [0; 16384]);
    let mut left = size;
    while left > 0 {
        let n = left.min(a.len() as u64) as usize;
        source.read_exact(&mut a[..n])?;
        existing.read_exact(&mut b[..n])?;
        if a[..n] != b[..n] {
            return Ok(false);
        }
        left -= n as u64;
    }
    Ok(true)
}

fn extract(job: &Job) -> Result<String> {
    let dest = &job.output;
    let mut file =
        File::open(&job.input).context(tr("无法打开输入文件", "Could not open the input file"))?;
    let metadata = file.metadata()?;
    ensure!(
        metadata.is_file(),
        tr("输入必须是普通文件", "Input must be a regular file")
    );
    let range = swf_input::projector_range(&mut file)?;
    let size = range.end - range.start;
    file.seek(SeekFrom::Start(range.start))?;

    if let Some(mut existing) = job.existing_output(job.preserve_times)? {
        ensure!(
            matching_output(&mut file, &mut existing, size)?,
            tr_format!(
                "{} 已存在且内容不同，已保留。请用 -o 指定其他路径",
                "Kept {} because its contents differ. Use -o to choose a different path",
                dest.display()
            )
        );
        if !job.preserve_times {
            return Ok(tr("内容一致，无需写入", "Identical content, no changes needed").into());
        }
        if job.dry_run {
            return Ok(tr(
                "内容一致，将仅同步时间",
                "Identical content, only timestamps would be updated",
            )
            .into());
        }
        job.sync_times(&metadata, &existing)?;
        return Ok(tr(
            "内容一致，已同步时间",
            "Identical content, timestamps updated",
        )
        .into());
    }
    if job.dry_run {
        return Ok(tr_format!("{size} 字节", "{size} bytes"));
    }

    let mut output = File::create_new(dest)
        .with_context(|| tr_format!("无法创建 {}", "Could not create {}", dest.display()))?;
    let written = (|| -> Result<()> {
        let copied = io::copy(&mut file.take(size), &mut output)?;
        ensure!(
            copied == size,
            tr(
                "读取期间输入文件被截断",
                "Input file was truncated while reading"
            )
        );
        output.sync_all()?;
        Ok(())
    })();
    if let Err(e) = written {
        drop(output);
        fs::remove_file(dest).with_context(|| {
            tr_format!(
                "无法清理未写完的 {}",
                "Could not remove the incomplete file {}",
                dest.display()
            )
        })?;
        return Err(e).with_context(|| {
            tr_format!("无法写完 {}", "Could not finish writing {}", dest.display())
        });
    }
    job.sync_times(&metadata, &output)?;
    Ok(tr_format!("{size} 字节", "{size} bytes"))
}

fn main() -> ExitCode {
    cli::run(TOOL, extract)
}
