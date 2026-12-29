use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Output};
use std::time::{Duration, UNIX_EPOCH};

const TOOLS: [(&str, &str); 2] = [
    (env!("CARGO_BIN_EXE_swf2html"), "html"),
    (env!("CARGO_BIN_EXE_exe2swf"), "swf"),
];
mod support;

fn test_projector() -> Vec<u8> {
    support::projector(&support::movie(swf::Compression::Zlib))
}

fn workspace(label: &str) -> PathBuf {
    let dir = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join(".build")
        .join(format!("cli-{label}-{}", std::process::id()));
    fs::create_dir_all(dir.parent().unwrap()).unwrap();
    fs::create_dir(&dir).unwrap();
    dir
}

fn run(tool: &str, dir: &Path, args: &[&str], code: i32) -> Output {
    let out = Command::new(tool)
        .current_dir(dir)
        .args(args)
        .output()
        .unwrap();
    assert_eq!(out.status.code(), Some(code), "{tool} {args:?} {out:?}");
    out
}

#[test]
fn both_programs_explain_shared_options_and_exit_codes() {
    for (tool, ext) in TOOLS {
        let cwd = Path::new(".");
        let name = Path::new(tool).file_stem().unwrap().to_str().unwrap();
        let help = run(tool, cwd, &["--lang", "zh", "--help"], 0);
        assert!(help.stderr.is_empty());
        let text = std::str::from_utf8(&help.stdout).unwrap();
        assert_eq!(text.contains("-P, --no-play-button"), ext == "html");
        assert_eq!(text.contains("-C, --no-compress"), ext == "html");
        for term in [
            name,
            "用法",
            "示例",
            "退出码",
            "--output",
            "--output-dir",
            "--lang",
            "-T, --no-preserve-times",
            "--dry-run",
            "--quiet",
            "--version",
        ] {
            assert!(text.contains(term), "{term}");
        }
        for sample in ["可恶洋葱", "霸王餐", "月岬灯塔", "双轨实验室"] {
            assert!(!text.contains(sample));
        }
        assert_eq!(run(tool, cwd, &["-h", "--lang=zh"], 0).stdout, help.stdout);
        for flag in ["-V", "--version"] {
            let v = run(tool, cwd, &[flag], 0);
            assert_eq!(
                std::str::from_utf8(&v.stdout).unwrap().trim(),
                format!("{name} {}", env!("CARGO_PKG_VERSION"))
            );
        }
    }
}

#[test]
fn automatic_language_is_consistent_for_both_tools() {
    let dir = workspace("automatic-language");
    fs::write(dir.join("demo.exe"), test_projector()).unwrap();
    let default_help = run(TOOLS[0].0, &dir, &["--help"], 0);
    let zh_help = run(TOOLS[0].0, &dir, &["--lang=zh", "--help"], 0);
    let lang = if default_help.stdout == zh_help.stdout {
        "zh"
    } else {
        "en"
    };
    for (tool, ext) in TOOLS {
        let help = run(tool, &dir, &["--lang", lang, "--help"], 0);
        for flag in ["--help", "-h", "/?"] {
            assert_eq!(run(tool, &dir, &[flag], 0).stdout, help.stdout);
        }
        assert_eq!(run(tool, &dir, &[], 2).stderr, help.stdout);
        assert_eq!(
            run(tool, &dir, &["--unknown"], 2).stderr,
            run(tool, &dir, &["--unknown", "--lang", lang], 2).stderr
        );
        let automatic = run(tool, &dir, &["demo.exe"], 0);
        let path = dir.join("demo").with_extension(ext);
        let bytes = fs::read(&path).unwrap();
        fs::remove_file(&path).unwrap();
        let explicit = run(tool, &dir, &["--lang", lang, "demo.exe"], 0);
        assert_eq!(automatic.stdout, explicit.stdout);
        assert_eq!(bytes, fs::read(&path).unwrap());
    }
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn language_applies_to_help_and_errors_in_any_option_order() {
    for (tool, ext) in TOOLS {
        let cwd = Path::new(".");
        let en = run(tool, cwd, &["--help", "--lang=en"], 0);
        assert_eq!(en.stdout, run(tool, cwd, &["--lang", "en", "/?"], 0).stdout);
        let zh = run(tool, cwd, &["--unknown", "--lang", "zh"], 2);
        assert!(String::from_utf8_lossy(&zh.stderr).starts_with("参数错误"));
        let text = std::str::from_utf8(&en.stdout).unwrap();
        for term in ["Usage", "Options", "--lang", "Examples", "Exit codes"] {
            assert!(text.contains(term), "{term}");
        }
        assert!(text.is_ascii());
        assert_eq!(text.contains("--no-play-button"), ext == "html");
        assert_eq!(text.contains("--no-compress"), ext == "html");
        for args in [
            &["--lang"][..],
            &["--lang="],
            &["--lang", "xx", "--help"],
            &["--lang=en", "--lang", "zh", "demo.exe"],
        ] {
            let output = run(tool, cwd, args, 2);
            assert!(String::from_utf8_lossy(&output.stderr).contains("--lang"));
        }
        for args in [
            &["--unknown", "--lang", "en"][..],
            &["-o", "--lang=en", "other", "demo.exe"],
            &["--lang", "en", "-o", "out", "-d", "dir", "demo.exe"],
        ] {
            let output = run(tool, cwd, args, 2);
            let error = String::from_utf8_lossy(&output.stderr);
            assert!(error.starts_with("Invalid arguments") && error.contains("--lang en --help"));
            assert!(error.is_ascii());
        }
    }
}

#[test]
fn english_batch_keeps_filenames_movie_data_and_exit_codes() {
    let dir = workspace("language");
    let movie = support::movie(swf::Compression::None);
    let mut payload = movie.clone();
    payload.extend_from_slice(&[0; 12]);
    let exe = support::projector(&payload);
    fs::write(dir.join("播放.exe"), &exe).unwrap();
    fs::write(dir.join("--lang=en"), &exe).unwrap();
    fs::write(dir.join("bad.exe"), b"MZ").unwrap();
    for (tool, ext) in TOOLS {
        let output = run(tool, &dir, &["--lang=zh", "-n", "--", "--lang=en"], 0);
        assert!(String::from_utf8_lossy(&output.stdout).contains("预检通过"));
        let output = run(tool, &dir, &["--lang=en", "-n", "播放.exe", "bad.exe"], 1);
        let dry = String::from_utf8_lossy(&output.stdout);
        let err = String::from_utf8_lossy(&output.stderr);
        assert!(dry.contains("Dry run passed") && dry.contains("播放.exe"));
        assert!(dry.contains("Checked 2 files, 1 succeeded, 1 failed"));
        assert!(err.contains("Warning") && err.contains("12 trailing bytes"));
        assert!(err.contains("Failed  bad.exe") && err.contains("too short"));
        assert!(err.is_ascii());
        let path = dir.join("播放").with_extension(ext);
        assert!(!path.exists());
        let quiet = run(
            tool,
            &dir,
            &["-q", "--lang", "en", "播放.exe", "missing.exe"],
            1,
        );
        assert!(quiet.stdout.is_empty() && quiet.stderr.is_ascii());
        assert!(String::from_utf8_lossy(&quiet.stderr).starts_with("Failed  missing.exe"));
        if ext == "swf" {
            assert_eq!(fs::read(&path).unwrap(), movie);
            let again = run(tool, &dir, &["--lang=en", "播放.exe"], 0);
            assert!(String::from_utf8_lossy(&again.stdout).contains("Identical content"));
        } else {
            let en = fs::read_to_string(&path).unwrap();
            assert!(en.contains("navigator.language"));
            assert!(en.contains("<title>播放</title>"));
            assert!(en
                .split_once("<script>")
                .unwrap()
                .1
                .contains("Playback paused"));
            run(tool, &dir, &["--lang", "zh", "播放.exe"], 0);
            let zh = fs::read_to_string(&path).unwrap();
            assert!(zh == en, "CLI language affected the standalone page");
            run(tool, &dir, &["--lang=en", "-P", "播放.exe"], 0);
            assert!(!fs::read_to_string(&path).unwrap().contains("<button"));
        }
        fs::write(&path, b"keep").unwrap();
        let out = run(tool, &dir, &["--lang=en", "播放.exe"], 1);
        assert!(String::from_utf8_lossy(&out.stderr).contains("Use -o"));
        assert_eq!(fs::read(&path).unwrap(), b"keep");
    }
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn conversion_warnings_follow_the_cli_but_the_page_keeps_both_languages() {
    let dir = workspace("browser-language");
    let mut header = swf::Header::default_with_swf_version(8);
    header.stage_size = swf::Rectangle::ZERO;
    header.frame_rate = swf::Fixed8::from_f32(12.);
    header.stage_size.x_max = swf::Twips::from_pixels(80.);
    header.stage_size.y_max = swf::Twips::from_pixels(40.);
    header.num_frames = 1;
    let mut bytes = Vec::new();
    let tags = [swf::Tag::DoAction(&[8, 0]), swf::Tag::ShowFrame];
    swf::write_swf(&header, &tags, &mut bytes).unwrap();
    fs::write(dir.join("broken.swf"), bytes).unwrap();
    let path = dir.join("broken.html");
    let zh = run(TOOLS[0].0, &dir, &["--lang=zh", "broken.swf"], 0);
    let page = fs::read_to_string(&path).unwrap();
    let en = run(TOOLS[0].0, &dir, &["--lang=en", "broken.swf"], 0);
    assert!(String::from_utf8_lossy(&zh.stderr).contains("时间轴 0 第 1 帧"));
    assert!(String::from_utf8_lossy(&en.stderr).contains("Timeline 0, frame 1"));
    let json = support::scene_json(&page);
    assert!(json.contains("时间轴 0 第 1 帧") && json.contains("Timeline 0, frame 1"));
    assert!(page == fs::read_to_string(path).unwrap());
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn compression_is_optional_for_html_only() {
    let dir = workspace("compression");
    let tool = TOOLS[0].0;
    fs::write(
        dir.join("movie.swf"),
        support::movie(swf::Compression::None),
    )
    .unwrap();
    fs::write(dir.join("demo.exe"), test_projector()).unwrap();
    let page = dir.join("movie.html");
    run(tool, &dir, &["movie.swf"], 0);
    let packed = fs::read_to_string(&page).unwrap();
    assert!(packed.contains(r#"type="application/gzip" id="movie""#));
    assert!(packed.contains("DecompressionStream"));
    run(tool, &dir, &["-C", "movie.swf", "demo.exe"], 0);
    let plain = fs::read_to_string(&page).unwrap();
    assert!(plain.contains(r#"type="application/json" id="movie""#));
    assert!(!plain.contains("DecompressionStream"));
    assert!(plain.contains("<button"));
    assert!(packed.len() < plain.len());
    assert!(
        packed.split_once("<script>").unwrap().1.len()
            < plain.split_once("<script>").unwrap().1.len()
    );
    assert_eq!(support::scene_json(&packed), support::scene_json(&plain));
    let exe_page = fs::read_to_string(dir.join("demo.html")).unwrap();
    assert!(!exe_page.contains("DecompressionStream"));
    run(tool, &dir, &["--no-compress", "-P", "movie.swf"], 0);
    let direct = fs::read_to_string(&page).unwrap();
    assert!(!direct.contains("<button"));
    assert_eq!(
        plain.split_once("<canvas").unwrap().1,
        direct.split_once("<canvas").unwrap().1
    );
    run(tool, &dir, &["movie.swf"], 0);
    assert_eq!(fs::read_to_string(page).unwrap(), packed);
    for flag in ["-C", "--no-compress"] {
        run(TOOLS[1].0, &dir, &[flag, "demo.exe"], 2);
    }
    assert!(!dir.join("demo.swf").exists());
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn play_button_is_optional_for_html_only() {
    let dir = workspace("play-button");
    let tool = TOOLS[0].0;
    fs::write(dir.join("甲.swf"), support::movie(swf::Compression::Zlib)).unwrap();
    fs::write(dir.join("乙.exe"), test_projector()).unwrap();
    let page = dir.join("网页/甲.html");

    run(tool, &dir, &["-d", "网页", "甲.swf"], 0);
    let default = fs::read_to_string(&page).unwrap();
    assert!(default.contains(r#"<button id="enable-sound""#));

    run(tool, &dir, &["-P", "-d", "网页", "甲.swf", "乙.exe"], 0);
    let direct = fs::read_to_string(&page).unwrap();
    for html in [
        &direct,
        &fs::read_to_string(dir.join("网页/乙.html")).unwrap(),
    ] {
        assert!(!html.contains("<button"));
        assert!(!html.contains("#play-prompt"));
    }
    assert_eq!(
        direct.split_once("<canvas").unwrap().1,
        default.split_once("<canvas").unwrap().1
    );
    run(
        tool,
        &dir,
        &["--no-play-button", "-o", "另存.html", "甲.swf"],
        0,
    );
    assert_eq!(fs::read_to_string(dir.join("另存.html")).unwrap(), direct);
    run(tool, &dir, &["-d", "网页", "甲.swf"], 0);
    assert_eq!(fs::read_to_string(page).unwrap(), default);

    for flag in ["-P", "--no-play-button"] {
        run(TOOLS[1].0, &dir, &[flag, "乙.exe"], 2);
    }
    assert!(!dir.join("乙.swf").exists());
    fs::remove_dir_all(dir).unwrap();
}

#[cfg(windows)]
#[test]
fn no_preserve_times_leaves_timestamps_to_windows() {
    use std::os::windows::fs::FileTimesExt;

    let dir = workspace("system-times");
    let input = dir.join("动画.exe");
    fs::write(&input, test_projector()).unwrap();
    let stamp = |path: &Path, seconds| {
        let created = UNIX_EPOCH + Duration::from_secs(seconds);
        let modified = created + Duration::from_secs(3600);
        fs::File::options()
            .write(true)
            .open(path)
            .unwrap()
            .set_times(
                fs::FileTimes::new()
                    .set_created(created)
                    .set_modified(modified),
            )
            .unwrap();
        (created, modified)
    };
    let (created, modified) = stamp(&input, 1_000_000_000);
    for (tool, ext) in TOOLS {
        let path = dir.join("输出/动画").with_extension(ext);
        run(
            tool,
            &dir,
            &["--lang=zh", "--no-preserve-times", "-d", "输出", "动画.exe"],
            0,
        );
        let fresh = path.metadata().unwrap();
        assert_ne!(fresh.created().unwrap(), created);
        assert_ne!(fresh.modified().unwrap(), modified);
        let bytes = fs::read(&path).unwrap();
        let (old_created, old_modified) = stamp(&path, 1_200_000_000);
        let out = run(
            tool,
            &dir,
            &["--lang", "zh", "-T", "-d", "输出", "动画.exe"],
            0,
        );
        assert!(!String::from_utf8_lossy(&out.stdout).contains("同步时间"));
        let updated = path.metadata().unwrap();
        assert_eq!(updated.created().unwrap(), old_created);
        if ext == "swf" {
            assert_eq!(updated.modified().unwrap(), old_modified);
        } else {
            assert_ne!(updated.modified().unwrap(), old_modified);
            assert_ne!(updated.modified().unwrap(), modified);
        }
        assert_eq!(fs::read(&path).unwrap(), bytes);
        run(tool, &dir, &["--lang=zh", "-d", "输出", "动画.exe"], 0);
        let restored = path.metadata().unwrap();
        assert_eq!(restored.created().unwrap(), created);
        assert_eq!(restored.modified().unwrap(), modified);
    }
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn invalid_options_and_collisions_do_not_start_the_batch() {
    let dir = workspace("invalid");
    let bytes = test_projector();
    fs::write(dir.join("一.exe"), &bytes).unwrap();
    fs::create_dir(dir.join("子目录")).unwrap();
    fs::write(dir.join("子目录/一.exe"), &bytes).unwrap();
    for (tool, ext) in TOOLS {
        for args in [
            &["一.exe", "--unknown"][..],
            &["-o"],
            &["一.exe", "-d", "-q"],
            &["--output=", "一.exe"],
            &["-o", "一.exe", "一.exe"],
            &["-o", "子目录", "一.exe"],
            &["-d", "一.exe", "一.exe"],
            &["一.exe", "-o", "out", "--output", "out"],
            &["-o", "out", "-d", "结果", "一.exe"],
            &["-o", "out", "一.exe", "子目录/一.exe"],
            &["-d", "结果", "一.exe", "子目录/一.exe"],
        ] {
            let out = run(tool, &dir, args, 2);
            assert!(out.stdout.is_empty());
            assert!(String::from_utf8_lossy(&out.stderr).contains("--help"));
        }
        assert!(!dir.join("结果").exists());
        assert!(!dir.join("out").exists());
        assert!(!dir.join("一").with_extension(ext).exists());
        assert_eq!(fs::read(dir.join("一.exe")).unwrap(), bytes);
    }
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn preview_never_writes_and_custom_output_keeps_source_times() {
    let dir = workspace("preview");
    let input = dir.join("-电影.exe");
    fs::write(&input, test_projector()).unwrap();
    for (tool, ext) in TOOLS {
        let name = format!("新 目录/另存.{ext}");
        let path = dir.join(&name);
        let out = run(
            tool,
            &dir,
            &["--dry-run", "-o", &name, "--", "-电影.exe"],
            0,
        );
        assert!(String::from_utf8_lossy(&out.stdout).contains(&name));
        assert!(!dir.join("新 目录").exists());
        let out = run(
            tool,
            &dir,
            &["-q", &format!("--output={name}"), "--", "-电影.exe"],
            0,
        );
        assert!(out.stdout.is_empty() && out.stderr.is_empty());
        let source = input.metadata().unwrap();
        let target = path.metadata().unwrap();
        assert_eq!(source.modified().unwrap(), target.modified().unwrap());
        #[cfg(windows)]
        assert_eq!(source.created().unwrap(), target.created().unwrap());

        let time = UNIX_EPOCH + Duration::from_secs(1_000_000_000);
        fs::File::options()
            .write(true)
            .open(&path)
            .unwrap()
            .set_modified(time)
            .unwrap();
        let bytes = fs::read(&path).unwrap();
        run(tool, &dir, &["-n", "--output", &name, "--", "-电影.exe"], 0);
        assert_eq!(path.metadata().unwrap().modified().unwrap(), time);
        assert_eq!(fs::read(&path).unwrap(), bytes);
        fs::write(&path, b"keep").unwrap();
        run(tool, &dir, &["-n", "-o", &name, "--", "-电影.exe"], 1);
        assert_eq!(fs::read(&path).unwrap(), b"keep");
        fs::remove_dir_all(dir.join("新 目录")).unwrap();
    }
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn directory_mode_continues_on_file_errors_and_quiet_reports_only_errors() {
    let dir = workspace("batch");
    let bytes = test_projector();
    fs::write(dir.join("甲.exe"), &bytes).unwrap();
    fs::write(dir.join("乙.exe"), &bytes).unwrap();
    for (tool, ext) in TOOLS {
        let out = run(
            tool,
            &dir,
            &["--lang=zh", "甲.exe", "--output-dir=批量 导出", "乙.exe"],
            0,
        );
        assert!(String::from_utf8_lossy(&out.stdout).contains("成功 2 个"));
        let out = run(
            tool,
            &dir,
            &[
                "--lang=zh",
                "--quiet",
                "-d",
                "另一个目录",
                "缺失.exe",
                "乙.exe",
            ],
            1,
        );
        assert!(out.stdout.is_empty());
        let errors = String::from_utf8_lossy(&out.stderr);
        assert!(errors.contains("缺失.exe") && !errors.contains("警告"));
        for name in ["甲", "乙"] {
            assert!(dir
                .join("批量 导出")
                .join(name)
                .with_extension(ext)
                .is_file());
            assert!(!dir.join(name).with_extension(ext).exists());
        }
        let a = dir.join("批量 导出/乙").with_extension(ext);
        let b = dir.join("另一个目录/乙").with_extension(ext);
        assert_eq!(fs::read(a).unwrap(), fs::read(b).unwrap());
    }
    fs::remove_dir_all(dir).unwrap();
}
