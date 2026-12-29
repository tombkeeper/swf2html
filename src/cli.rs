use anyhow::{bail, ensure, Context, Result};
use std::{
    collections::HashMap,
    env,
    ffi::OsString,
    fs, io,
    path::{Path, PathBuf},
    process::ExitCode,
    sync::atomic::{AtomicBool, Ordering},
};

const VERSION: &str = env!("CARGO_PKG_VERSION");

// Both tools handle a single batch per process. Pick its language before
// parsing the other switches so even early diagnostics use the requested one.
static ENGLISH: AtomicBool = AtomicBool::new(false);

#[cfg(any(windows, test))]
fn is_chinese_langid(id: u16) -> bool {
    // PRIMARYLANGID discards the region and script bits of a Windows LANGID.
    const LANG_CHINESE: u16 = 0x04;
    id & 0x03ff == LANG_CHINESE
}

#[cfg(windows)]
fn system_uses_chinese() -> bool {
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GetUserDefaultUILanguage() -> u16;
    }
    // SAFETY: This parameterless Win32 function returns a LANGID by value.
    // Use the current user's display language, independently of region settings.
    is_chinese_langid(unsafe { GetUserDefaultUILanguage() })
}

#[cfg(any(not(windows), test))]
fn is_chinese_locale(locale: &str) -> bool {
    locale
        .split(['-', '_', '.', '@'])
        .next()
        .is_some_and(|s| s.eq_ignore_ascii_case("zh"))
}

#[cfg(not(windows))]
fn system_uses_chinese() -> bool {
    ["LC_ALL", "LC_MESSAGES", "LANG"]
        .into_iter()
        .find_map(|key| env::var(key).ok().filter(|s| !s.is_empty()))
        .is_some_and(|locale| is_chinese_locale(&locale))
}

pub fn english() -> bool {
    ENGLISH.load(Ordering::Relaxed)
}

pub fn tr(zh: &'static str, en: &'static str) -> &'static str {
    if english() {
        en
    } else {
        zh
    }
}

// Check the placeholders in both languages at compile time. Never translate
// formatted strings, which can contain paths or text supplied by a movie.
#[macro_export]
macro_rules! tr_format {
    ($zh:literal, $en:literal $(, $arg:expr)* $(,)?) => {
        if $crate::cli::english() {
            format!($en $(, $arg)*)
        } else {
            format!($zh $(, $arg)*)
        }
    };
}

pub struct Tool {
    pub name: &'static str,
    pub extension: &'static str,
    pub zh: Description,
    pub en: Description,
}

pub struct Description {
    pub about: &'static str,
    pub existing: &'static str,
    pub examples: &'static str,
}

impl Tool {
    fn exports_html(&self) -> bool {
        self.extension == "html"
    }

    fn help(&self) -> String {
        let html_options = if self.exports_html() {
            tr(
                "  -P, --no-play-button     不显示播放按钮，打开网页后直接播放画面\n  -C, --no-compress        不精简播放引擎，不压缩场景数据\n",
                "  -P, --no-play-button     Start the animation without a play button\n  -C, --no-compress        Keep the original player and uncompressed scene JSON\n",
            )
        } else {
            ""
        };
        let (name, extension) = (self.name, self.extension);
        let Description {
            about,
            existing,
            examples,
        } = if english() { &self.en } else { &self.zh };
        if english() {
            return format!(
                "{name} {VERSION}  {about}

Usage  {name} [options] <input>...

Options
  -o, --output <file>      Set the output path for a single input
  -d, --output-dir <dir>   Save outputs in this directory, keeping base names
  -T, --no-preserve-times  Let the system manage output timestamps
{html_options}  -n, --dry-run            Check inputs and output conflicts without writing
  -q, --quiet              Show errors only
      --lang <zh|en>       Set the CLI language. By default, use Chinese
                           for a Chinese system display language, English otherwise
  -h, --help, /?           Show this help
  -V, --version            Show the version
  --                       Treat the remaining arguments as input paths

Output
  By default, save .{extension} files beside the inputs with the same base names.
  Copy creation and last modified times unless -T is set.
  Use either -o or -d. Missing directories are created automatically.
  If two inputs share a destination, the entire batch is canceled.
  {existing}
  Input EXE files are read without running them.

Examples
{examples}

Exit codes  0 Success    1 File processing failed    2 Invalid arguments"
            );
        }
        format!(
            "{name} {VERSION}  {about}

用法  {name} [选项] <输入文件>...

选项
  -o, --output <文件>      指定输出文件路径，仅限单个输入
  -d, --output-dir <目录>  按原文件名批量输出到指定目录
  -T, --no-preserve-times  不复制源文件时间，由系统管理输出文件时间
{html_options}  -n, --dry-run            检查输入和输出冲突，不写入文件或目录
  -q, --quiet              只显示错误
      --lang <zh|en>       指定命令行语言。默认中文系统用中文，其他系统用英文
  -h, --help, /?           显示帮助
  -V, --version            显示版本
  --                       后续参数均视为文件名

输出
  默认在源文件旁生成同名 .{extension}，保留创建时间和最后修改时间。
  -o 和 -d 只能选一个。程序会自动创建缺少的目录。
  同一批输入若指向相同的输出路径，整批取消。
  {existing}
  只读取输入文件，不运行 EXE。

示例
{examples}

退出码  0 成功    1 文件处理失败    2 参数错误"
        )
    }
}

pub struct Job {
    pub input: PathBuf,
    pub output: PathBuf,
    pub dry_run: bool,
    pub preserve_times: bool,
    pub play_button: bool,
    pub compress: bool,
}

impl Job {
    pub fn sync_times(&self, source: &fs::Metadata, output: &fs::File) -> Result<()> {
        if self.preserve_times && !self.dry_run {
            output
                .set_times(crate::source_times(source)?)
                .with_context(|| {
                    tr_format!(
                        "无法同步 {} 的文件时间",
                        "Could not copy timestamps to {}",
                        self.output.display()
                    )
                })?;
        }
        Ok(())
    }

    // Only called after validating the input. Preview must leave no directories behind.
    pub fn existing_output(&self, needs_write: bool) -> Result<Option<fs::File>> {
        let dest = &self.output;
        if let Some(dir) = dest.parent().filter(|p| !p.as_os_str().is_empty()) {
            if self.dry_run {
                if let Some(ancestor) = dir.ancestors().find(|p| p.exists()) {
                    ensure!(
                        ancestor.is_dir(),
                        tr_format!("{} 不是目录", "{} is not a directory", ancestor.display())
                    );
                }
            } else {
                fs::create_dir_all(dir).with_context(|| {
                    tr_format!(
                        "无法创建目录 {}",
                        "Could not create directory {}",
                        dir.display()
                    )
                })?;
            }
        }
        let info = match dest.symlink_metadata() {
            Ok(info) => info,
            Err(err) if err.kind() == io::ErrorKind::NotFound => return Ok(None),
            Err(err) => {
                return Err(err).with_context(|| {
                    tr_format!("无法检查 {}", "Could not inspect {}", dest.display())
                })
            }
        };
        ensure!(
            info.is_file(),
            tr_format!(
                "{} 不是普通文件，拒绝覆盖",
                "Refusing to overwrite {} because it is not a regular file",
                dest.display()
            )
        );
        // Verify contents and write through the same handle. A preview only needs read access.
        fs::File::options()
            .read(true)
            .write(needs_write && !self.dry_run)
            .open(dest)
            .map(Some)
            .with_context(|| tr_format!("无法打开 {}", "Could not open {}", dest.display()))
    }
}

enum Command {
    Help,
    Version,
    Process { jobs: Vec<Job>, quiet: bool },
}

fn select_language(args: &[OsString]) -> Result<()> {
    let mut selected = false;
    let mut args = args.iter().take_while(|arg| *arg != "--");
    while let Some(arg) = args.next() {
        let value = match arg.to_str() {
            Some("--lang") => args.next().and_then(|s| s.to_str()),
            Some(s) if s.starts_with("--lang=") => s.strip_prefix("--lang="),
            _ => continue,
        };
        ensure!(
            !selected,
            tr("--lang 只能指定一次", "Specify --lang only once")
        );
        let en = match value {
            Some("zh") => false,
            Some("en") => true,
            _ => bail!(tr(
                "--lang 需要 zh 或 en",
                "Expected --lang zh or --lang en"
            )),
        };
        ENGLISH.store(en, Ordering::Relaxed);
        selected = true;
    }
    Ok(())
}

fn path_key(path: &Path) -> Result<PathBuf> {
    // Resolve existing parent aliases even for outputs that do not exist yet.
    let mut key = std::path::absolute(path)?;
    if let (Some(dir), Some(name)) = (key.parent(), key.file_name()) {
        if let Ok(real) = dir.canonicalize() {
            key = real.join(name);
        }
    }
    #[cfg(windows)]
    let key = PathBuf::from(key.to_string_lossy().to_uppercase());
    Ok(key)
}

fn parse(tool: &Tool, args: impl Iterator<Item = OsString>) -> Result<Command> {
    let mut args = args.peekable();
    let mut inputs = Vec::new();
    let (mut file, mut dir) = (None, None);
    let (mut dry_run, mut quiet) = (false, false);
    let mut preserve_times = true;
    let mut play_button = tool.exports_html();
    let mut compress = tool.exports_html();
    while let Some(arg) = args.next() {
        let text = arg.to_string_lossy();
        match text.as_ref() {
            "-h" | "--help" | "/?" => return Ok(Command::Help),
            "-V" | "--version" => return Ok(Command::Version),
            "-q" | "--quiet" => quiet = true,
            "-T" | "--no-preserve-times" => preserve_times = false,
            "-P" | "--no-play-button" if tool.exports_html() => play_button = false,
            "-C" | "--no-compress" if tool.exports_html() => compress = false,
            "-n" | "--dry-run" => dry_run = true,
            // Already validated by select_language. Consume it here so a
            // missing path in "-o --lang en ..." still reports an error.
            "--lang" => {
                args.next();
            }
            _ if text.starts_with("--lang=") => (),
            "--" => {
                inputs.extend(args.map(PathBuf::from));
                break;
            }
            _ if text.starts_with('-') => {
                let (flag, value) = match text.split_once('=') {
                    Some((key, value)) if key.starts_with("--") => {
                        (key, Some(OsString::from(value)))
                    }
                    _ => (text.as_ref(), None),
                };
                let (slot, label) = match flag {
                    "-o" | "--output" => (&mut file, tr("输出文件", "output file")),
                    "-d" | "--output-dir" => (&mut dir, tr("输出目录", "output directory")),
                    _ => bail!(tr_format!(
                        "未知选项 {text}。文件名以 - 开头时，请在它前面加 --",
                        "Unknown option {text}. Use -- before a filename starting with -"
                    )),
                };
                ensure!(
                    slot.is_none(),
                    tr_format!("{label}只能指定一次", "Specify the {label} only once")
                );
                let value = value.or_else(|| {
                    args.next_if(|v| !v.to_string_lossy().starts_with('-') && v != "/?")
                });
                let path = value.filter(|v| !v.is_empty()).with_context(|| {
                    tr_format!(
                        "{flag} 后缺少{label}路径",
                        "Expected an {label} path after {flag}"
                    )
                })?;
                *slot = Some(PathBuf::from(path));
            }
            _ => inputs.push(PathBuf::from(arg)),
        }
    }
    ensure!(
        !inputs.is_empty(),
        tr("请指定至少一个输入文件", "Specify at least one input file")
    );
    ensure!(
        file.is_none() || dir.is_none(),
        tr("-o 和 -d 不能同时使用", "Cannot combine -o and -d")
    );
    ensure!(
        file.is_none() || inputs.len() == 1,
        tr(
            "-o 只能用于单个输入，批量输出请用 -d",
            "-o requires a single input. Use -d for multiple files"
        )
    );
    if let Some(path) = &file {
        ensure!(
            path.file_name().is_some()
                && !path.is_dir()
                && !path.to_string_lossy().ends_with(std::path::is_separator),
            tr(
                "-o 需要文件名，指定目录请用 -d",
                "-o requires a filename. Use -d for a directory"
            )
        );
    }
    if let Some(path) = &dir {
        ensure!(
            !path.exists() || path.is_dir(),
            tr_format!(
                "-d 需要目录，{} 已是文件",
                "-d requires a directory, but {} is a file",
                path.display()
            )
        );
    }

    let mut jobs = Vec::new();
    let mut targets = HashMap::new();
    for input in &inputs {
        let name = input
            .file_name()
            .context(tr("输入路径缺少文件名", "Missing filename in input path"))?;
        let output = match (&file, &dir) {
            (Some(path), _) => path.clone(),
            (_, Some(folder)) => folder.join(name).with_extension(tool.extension),
            _ => input.with_extension(tool.extension),
        };
        if let Some(previous) = targets.insert(path_key(&output)?, input) {
            bail!(tr_format!(
                "{} 和 {} 都将写入 {}，请分别用 -o 指定不同文件",
                "{} and {} both write to {}. Use separate -o commands to choose different files",
                previous.display(),
                input.display(),
                output.display()
            ));
        }
        jobs.push(Job {
            input: input.clone(),
            output,
            dry_run,
            preserve_times,
            play_button,
            compress,
        });
    }
    for input in &inputs {
        ensure!(
            !targets.contains_key(&path_key(input)?),
            tr_format!(
                "输出与输入 {} 重合，请另选路径",
                "Output would overwrite input {}. Choose another path",
                input.display()
            )
        );
    }
    Ok(Command::Process { jobs, quiet })
}

// The command-line tools process one batch per process. Decoder diagnostics
// follow the same quiet setting as the progress lines.
static QUIET: AtomicBool = AtomicBool::new(false);

pub fn warn(message: impl std::fmt::Display) {
    if !QUIET.load(Ordering::Relaxed) {
        eprintln!("{}  {message}", tr("警告", "Warning"));
    }
}

fn diagnostic(err: &anyhow::Error) -> String {
    if !english() {
        return format!("{err:#}");
    }
    // Windows formats OS errors in the system language. Keep the native
    // error number and use Rust's English description in English mode.
    err.chain()
        .map(|cause| {
            if let Some(io) = cause.downcast_ref::<io::Error>() {
                if let Some(code) = io.raw_os_error() {
                    if io.kind() == io::ErrorKind::NotFound {
                        return format!("File or directory not found (OS error {code})");
                    }
                    return format!("{} (OS error {code})", io.kind());
                }
            }
            cause.to_string()
        })
        .collect::<Vec<_>>()
        .join(": ")
}

pub fn run(tool: Tool, process: fn(&Job) -> Result<String>) -> ExitCode {
    ENGLISH.store(!system_uses_chinese(), Ordering::Relaxed);
    let args: Vec<_> = env::args_os().skip(1).collect();
    if args.is_empty() {
        eprintln!("{}", tool.help());
        return ExitCode::from(2);
    }
    let (jobs, quiet) = match select_language(&args).and_then(|_| parse(&tool, args.into_iter())) {
        Ok(Command::Help) => {
            println!("{}", tool.help());
            return ExitCode::SUCCESS;
        }
        Ok(Command::Version) => {
            println!("{} {VERSION}", tool.name);
            return ExitCode::SUCCESS;
        }
        Err(err) => {
            let detail = diagnostic(&err);
            eprintln!(
                "{}",
                tr_format!(
                    "参数错误  {detail}\n运行 {} --help 查看用法。",
                    "Invalid arguments  {detail}\nRun {} --lang en --help for usage.",
                    tool.name
                )
            );
            return ExitCode::from(2);
        }
        Ok(Command::Process { jobs, quiet }) => (jobs, quiet),
    };
    QUIET.store(quiet, Ordering::Relaxed);
    let mut failed = 0;
    for job in &jobs {
        let input = job.input.display();
        match process(job) {
            Ok(detail) if !quiet => {
                let status = if job.dry_run {
                    tr("预检通过", "Dry run passed")
                } else {
                    tr("完成", "Done")
                };
                println!("{status}  {input} -> {}  ({detail})", job.output.display());
            }
            Ok(_) => (),
            Err(err) => {
                failed += 1;
                eprintln!("{}  {input}  {}", tr("失败", "Failed"), diagnostic(&err));
            }
        }
    }
    if jobs.len() > 1 && !quiet {
        let status = if jobs[0].dry_run {
            tr("预检", "Checked")
        } else {
            tr("处理", "Processed")
        };
        println!(
            "{}",
            tr_format!(
                "{status} {} 个文件，成功 {} 个，失败 {failed} 个",
                "{status} {} files, {} succeeded, {failed} failed",
                jobs.len(),
                jobs.len() - failed
            )
        );
    }
    if failed == 0 {
        ExitCode::SUCCESS
    } else {
        ExitCode::FAILURE
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn windows_language_follows_the_primary_language() {
        // Mainland China, Taiwan, Hong Kong, Singapore, Macao, Hans and Hant.
        for id in [0x0804, 0x0404, 0x0c04, 0x1004, 0x1404, 0x0004, 0x7c04] {
            assert!(is_chinese_langid(id), "{id:#06x}");
        }
        for id in [0x0409, 0x0809, 0x0411, 0x040c, 0x0407, 0x1400, 0] {
            assert!(!is_chinese_langid(id), "{id:#06x}");
        }
    }

    #[test]
    fn locale_uses_the_language_subtag_only() {
        for locale in ["zh", "zh_CN.UTF-8", "zh-TW", "ZH-Hant-HK", "zh@Hans"] {
            assert!(is_chinese_locale(locale), "{locale}");
        }
        for locale in ["en_CN", "ja_JP.UTF-8", "C", "POSIX", "zho", ""] {
            assert!(!is_chinese_locale(locale), "{locale}");
        }
    }
}
