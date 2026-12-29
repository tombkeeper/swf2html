use std::fs;
use std::path::PathBuf;
use std::process::Command;
mod support;
use support::{movie, projector};
use swf::Compression;

const PROGRAM: &str = env!("CARGO_BIN_EXE_exe2swf");

fn workspace(label: &str) -> PathBuf {
    let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join(".build")
        .join(format!("exe2swf-{label}-{}", std::process::id()));
    fs::create_dir_all(dir.parent().unwrap()).unwrap();
    fs::create_dir(&dir).unwrap();
    dir
}

#[test]
fn preserves_all_three_storage_formats() {
    let dir = workspace("formats");
    let mut batch = Command::new(PROGRAM);
    let mut expected = Vec::new();
    for (name, codec) in [
        ("未压缩 1", Compression::None),
        ("压缩 2", Compression::Zlib),
        ("压缩 3", Compression::Lzma),
    ] {
        let data = movie(codec);
        let input = dir.join(format!("{name}.EXE"));
        fs::write(&input, projector(&data)).unwrap();
        batch.arg(&input);
        expected.push((input.with_extension("swf"), data));
    }
    assert!(batch.output().unwrap().status.success());
    for (path, data) in expected {
        assert_eq!(fs::read(&path).unwrap(), data);
        let source = fs::metadata(path.with_extension("EXE")).unwrap();
        let out = fs::metadata(&path).unwrap();
        assert_eq!(out.modified().unwrap(), source.modified().unwrap());
        #[cfg(windows)]
        assert_eq!(out.created().unwrap(), source.created().unwrap());
    }
    fs::remove_dir_all(dir).unwrap();
}

#[cfg(windows)]
#[test]
fn copies_distinct_windows_timestamps_and_repairs_existing_output() {
    use std::os::windows::fs::FileTimesExt;
    use std::time::{Duration, UNIX_EPOCH};

    let dir = workspace("times");
    let input = dir.join("源文件.EXE");
    let output = dir.join("指定输出.swf");
    let data = movie(Compression::Zlib);
    fs::write(&input, projector(&data)).unwrap();
    let mut command = Command::new(PROGRAM);
    command.arg("-o").arg(&output).arg(&input);

    // Preserve subsecond precision even if the file was copied after editing.
    for seconds in [1_600_000_000, 1_700_000_000] {
        let created = UNIX_EPOCH + Duration::new(seconds, 123_456_700);
        let modified = UNIX_EPOCH + Duration::new(seconds - 86400, 987_654_300);
        fs::File::options()
            .write(true)
            .open(&input)
            .unwrap()
            .set_times(
                fs::FileTimes::new()
                    .set_created(created)
                    .set_modified(modified),
            )
            .unwrap();
        let run = command.output().unwrap();
        assert!(
            run.status.success(),
            "{}",
            String::from_utf8_lossy(&run.stderr)
        );
        for path in [&input, &output] {
            let meta = fs::metadata(path).unwrap();
            assert_eq!(meta.created().unwrap(), created);
            assert_eq!(meta.modified().unwrap(), modified);
        }
        assert_eq!(fs::read(&output).unwrap(), data);
    }
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn projector_matches_embedded_bytes_and_never_clobbers() {
    let dir = workspace("sample");
    let data = movie(Compression::None);
    let input = dir.join("演示.exe");
    fs::write(&input, projector(&data)).unwrap();
    check_extraction(&input, &dir, &data);
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn extracts_only_the_verified_fws_before_projector_trailing_data() {
    let dir = workspace("trailing");
    let data = movie(Compression::None);
    let input = dir.join("带附加数据.exe");
    let output = input.with_extension("swf");
    for suffix in [vec![0x7f], vec![0; 100], b"\xff\0\0\x02X\0FWS".to_vec()] {
        let mut payload = data.clone();
        payload.extend_from_slice(&suffix);
        fs::write(&input, projector(&payload)).unwrap();
        let dry = Command::new(PROGRAM)
            .arg("--lang=zh")
            .arg("-n")
            .arg(&input)
            .output()
            .unwrap();
        assert!(dry.status.success() && !output.exists());
        assert!(String::from_utf8_lossy(&dry.stdout).contains(&format!("{} 字节", data.len())));
        assert!(String::from_utf8_lossy(&dry.stderr)
            .contains(&format!("{} 字节尾随数据", suffix.len())));
        let run = Command::new(PROGRAM)
            .arg("-q")
            .arg(&input)
            .output()
            .unwrap();
        assert!(run.status.success() && run.stdout.is_empty() && run.stderr.is_empty());
        assert_eq!(fs::read(&output).unwrap(), data);
        fs::remove_file(&output).unwrap();
    }
    check_extraction(&input, &dir, &data);
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn refuses_to_trim_an_unverified_fws() {
    let dir = workspace("bad-end");
    let data = movie(Compression::None);
    let end = data.len();
    let mut invalid = Vec::new();
    // Move the declared boundary into a tag body ending in zeroes, before
    // End, after End, and past all available bytes.
    for length in [end - 6, end - 2, end + 2, end + 9] {
        let mut damaged = data.clone();
        damaged[4..8].copy_from_slice(&(length as u32).to_le_bytes());
        invalid.push(damaged);
    }
    let mut wrong_frames = data.clone();
    let count = 8 + (5 + 4 * usize::from(data[8] >> 3)).div_ceil(8) + 2;
    wrong_frames[count..count + 2].copy_from_slice(&4u16.to_le_bytes());
    invalid.push(wrong_frames);
    let mut missing_end = data;
    missing_end[end - 2..].copy_from_slice(&(9u16 << 6).to_le_bytes());
    invalid.push(missing_end);
    let path = dir.join("invalid.exe");
    for mut damaged in invalid {
        damaged.extend_from_slice(&[0; 8]);
        fs::write(&path, projector(&damaged)).unwrap();
        assert!(!Command::new(PROGRAM)
            .arg(&path)
            .output()
            .unwrap()
            .status
            .success());
        assert!(!path.with_extension("swf").exists());
    }
    fs::remove_dir_all(dir).unwrap();
}

#[cfg(feature = "real-samples")]
#[test]
fn real_projector_matches_embedded_bytes_and_never_clobbers() {
    let dir = workspace("real");
    let input = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("examples/real/霸王餐.EXE");
    let bytes = fs::read(&input).unwrap();
    check_extraction(&input, &dir, &bytes[286720..286720 + 445840]);
    fs::remove_dir_all(dir).unwrap();
}

fn check_extraction(input: &std::path::Path, dir: &std::path::Path, expected: &[u8]) {
    let output = dir.join("原版 作品.swf");
    let mut command = Command::new(PROGRAM);
    command.arg("-o").arg(&output).arg(input);
    assert!(command.output().unwrap().status.success());
    assert_eq!(fs::read(&output).unwrap(), expected);
    assert!(command.output().unwrap().status.success());
    let other = vec![b'x'; expected.len()];
    fs::write(&output, &other).unwrap();
    let before = fs::metadata(&output).unwrap();
    assert!(!command.output().unwrap().status.success());
    let after = fs::metadata(&output).unwrap();
    assert_eq!(after.modified().unwrap(), before.modified().unwrap());
    #[cfg(windows)]
    assert_eq!(after.created().unwrap(), before.created().unwrap());
    assert_eq!(fs::read(&output).unwrap(), other);
}

#[test]
fn rejects_broken_containers_and_continues_batch() {
    let dir = workspace("invalid");
    let swf = movie(Compression::None);
    let exe = projector(&swf);
    let mut invalid = vec![swf.clone(), exe[..exe.len() - 1].to_vec()];
    for i in [0, 63, 64, 256, 260, exe.len() - 8, exe.len() - 1] {
        let mut damaged = exe.clone();
        damaged[i] ^= 0xff;
        invalid.push(damaged);
    }
    let mut batch = Command::new(PROGRAM);
    for (i, data) in invalid.iter().enumerate() {
        let path = dir.join(format!("{i}.exe"));
        fs::write(&path, data).unwrap();
        batch.arg(path);
    }
    let valid = dir.join("valid.exe");
    fs::write(&valid, &exe).unwrap();
    assert!(!batch.arg(&valid).output().unwrap().status.success());
    for i in 0..invalid.len() {
        assert!(!dir.join(format!("{i}.swf")).exists());
    }
    assert_eq!(fs::read(valid.with_extension("swf")).unwrap(), swf);
    assert!(!Command::new(PROGRAM)
        .arg("-o")
        .arg(&valid)
        .arg(&valid)
        .output()
        .unwrap()
        .status
        .success());
    assert_eq!(fs::read(valid).unwrap(), exe);
    fs::remove_dir_all(dir).unwrap();
}
