mod support;
use base64::{engine::general_purpose::STANDARD, Engine};
use std::fs;
use std::path::PathBuf;
use std::process::Command;
use swf::Compression;

const PROGRAM: &str = env!("CARGO_BIN_EXE_swf2html");

fn workspace(label: &str) -> PathBuf {
    let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join(".build")
        .join(format!("swf2html-{label}-{}", std::process::id()));
    fs::create_dir_all(dir.parent().unwrap()).unwrap();
    fs::create_dir(&dir).unwrap();
    dir
}

fn export(dir: &std::path::Path, name: &str, data: &[u8]) -> String {
    let path = dir.join(name);
    fs::write(&path, data).unwrap();
    let out = Command::new(PROGRAM).arg(&path).output().unwrap();
    assert!(
        out.status.success(),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    fs::read_to_string(path.with_extension("html")).unwrap()
}

#[test]
fn projector_and_payload_export_identical_standalone_pages() {
    let dir = workspace("equivalent");
    for compression in [Compression::None, Compression::Zlib, Compression::Lzma] {
        let data = support::movie(compression);
        let exe = support::projector(&data);
        let page = export(&dir, "动画.swf", &data);
        assert_eq!(page, export(&dir, "动画.exe", &exe));
        assert!(!page.contains(&STANDARD.encode(&data)));
        assert!(!page.contains(&STANDARD.encode(&exe)));
        let json = support::scene_json(&page);
        assert!(!json.contains(&STANDARD.encode(&data)));
        assert!(!json.contains(&STANDARD.encode(&exe)));
        assert!(!page.contains("RufflePlayer"));
    }
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn trailing_data_is_only_accepted_inside_a_verified_projector() {
    let dir = workspace("trailing");
    let mut data = support::movie(Compression::None);
    let page = export(&dir, "movie.swf", &data);
    data.extend_from_slice(b"\xff\0\0\x02\x58\0\0");
    assert_eq!(page, export(&dir, "movie.exe", &support::projector(&data)));
    let standalone = dir.join("extra.swf");
    fs::write(&standalone, data).unwrap();
    assert!(!Command::new(PROGRAM)
        .arg(&standalone)
        .output()
        .unwrap()
        .status
        .success());
    assert!(!standalone.with_extension("html").exists());
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn exports_mp3_bytes_and_separate_playback_windows() {
    let dir = workspace("audio");
    let page = export(&dir, "音轨.swf", &support::movie(Compression::Zlib));
    let scene: serde_json::Value = serde_json::from_str(&support::scene_json(&page)).unwrap();
    assert_eq!(scene["timeline"].as_array().unwrap().len(), 3);
    assert_eq!(
        scene["sounds"]["1"]["mp3"],
        STANDARD.encode(support::audio_frame())
    );
    assert_eq!(
        scene["track"]["mp3"],
        STANDARD.encode(support::audio_frame().repeat(2))
    );
    assert_eq!(
        scene["track"]["windows"],
        serde_json::json!([[0, 1, 576], [2, 3, 1152]])
    );
    fs::remove_dir_all(dir).unwrap();
}

#[cfg(windows)]
#[test]
fn copies_each_inputs_times_on_creation_and_reconversion() {
    use std::os::windows::fs::FileTimesExt;
    use std::time::{Duration, UNIX_EPOCH};

    let dir = workspace("times");
    let data = support::movie(Compression::Zlib);
    let inputs = [dir.join("动画.SWF"), dir.join("演示.EXE")];
    fs::write(&inputs[0], &data).unwrap();
    fs::write(&inputs[1], support::projector(&data)).unwrap();

    for seconds in [1_600_000_000, 1_700_000_000] {
        let mut expected = Vec::new();
        for (index, path) in inputs.iter().enumerate() {
            let base = seconds + index as u64 * 3600;
            let created = UNIX_EPOCH + Duration::new(base, 123_456_700);
            let modified = UNIX_EPOCH + Duration::new(base - 86400, 987_654_300);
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
            expected.push((created, modified));
        }

        let run = Command::new(PROGRAM).args(&inputs).output().unwrap();
        assert!(
            run.status.success(),
            "{}",
            String::from_utf8_lossy(&run.stderr)
        );
        for (input, (created, modified)) in inputs.iter().zip(expected) {
            let output = input.with_extension("html");
            for path in [input, &output] {
                let meta = fs::metadata(path).unwrap();
                assert_eq!(meta.created().unwrap(), created, "{}", path.display());
                assert_eq!(meta.modified().unwrap(), modified, "{}", path.display());
            }
        }
    }
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn leaves_unrelated_html_and_its_times_untouched() {
    let dir = workspace("unrelated");
    let input = dir.join("sample.swf");
    fs::write(&input, support::movie(Compression::None)).unwrap();
    let output = input.with_extension("html");
    fs::write(&output, b"<p>keep</p>").unwrap();
    let before = fs::metadata(&output).unwrap();
    let run = Command::new(PROGRAM).arg(&input).output().unwrap();
    assert!(!run.status.success());
    let after = fs::metadata(&output).unwrap();
    assert_eq!(after.modified().unwrap(), before.modified().unwrap());
    #[cfg(windows)]
    assert_eq!(after.created().unwrap(), before.created().unwrap());
    assert_eq!(fs::read(&output).unwrap(), b"<p>keep</p>");
    fs::remove_dir_all(dir).unwrap();
}
