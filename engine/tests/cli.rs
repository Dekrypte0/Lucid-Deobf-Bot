use std::fs;
use std::path::PathBuf;
use std::process::{Command, Output};

const BIN: &str = env!("CARGO_BIN_EXE_bypassx-deobf");

fn fixture() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/escaped_hello.lua")
}

fn scratch(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("bypassx-cli-{}-{name}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).expect("mkdir");
    dir
}

/// Runs the engine with a scrubbed environment (no inherited secrets).
fn run(args: &[&str]) -> Output {
    Command::new(BIN)
        .args(args)
        .env_clear()
        .output()
        .expect("spawn engine")
}

fn code(o: &Output) -> i32 {
    o.status.code().unwrap_or(-1)
}

#[test]
fn version_is_first_line() {
    let o = run(&["--version"]);
    assert_eq!(code(&o), 0);
    let first = String::from_utf8_lossy(&o.stdout);
    let first = first.lines().next().unwrap_or("");
    assert!(first.starts_with("bypassx-deobf "), "got {first:?}");
}

#[test]
fn no_args_and_unknown_command_are_usage_errors() {
    assert_eq!(code(&run(&[])), 2);
    assert_eq!(code(&run(&["explode"])), 2);
}

#[test]
fn deobfuscate_fixture_recovers_literals() {
    let dir = scratch("ok");
    let out_path = dir.join("out.lua");
    let o = run(&[
        "deobfuscate",
        fixture().to_str().unwrap(),
        "--out",
        out_path.to_str().unwrap(),
    ]);
    assert_eq!(
        code(&o),
        0,
        "stderr: {}",
        String::from_utf8_lossy(&o.stderr)
    );
    let text = fs::read_to_string(&out_path).expect("read output");
    assert!(text.contains("local s = \"Hello\""), "{text}");
    assert!(text.contains("local t = (\"World\")"), "{text}");
    assert!(!text.contains("\\72"), "escape survived: {text}");
    let report = String::from_utf8_lossy(&o.stdout);
    assert!(report.contains("\"decoded_literals\":1"), "{report}");
    assert!(report.contains("\"char_folds\":1"), "{report}");
    assert!(report.contains("\"verified\":false"), "{report}");
    let _ = fs::remove_dir_all(dir);
}

#[test]
fn detect_reports_hint_json() {
    let o = run(&["detect", fixture().to_str().unwrap()]);
    assert_eq!(code(&o), 0);
    let s = String::from_utf8_lossy(&o.stdout);
    assert!(s.contains("\"primary\":null"), "{s}");
    assert!(s.contains("\"confidence\":\"hint\""), "{s}");
}

#[test]
fn oversize_input_is_rejected() {
    let o = run(&["detect", fixture().to_str().unwrap(), "--max-bytes", "10"]);
    assert_eq!(code(&o), 3);
}

#[test]
fn max_bytes_out_of_range_is_usage_error() {
    assert_eq!(
        code(&run(&[
            "detect",
            fixture().to_str().unwrap(),
            "--max-bytes",
            "0"
        ])),
        2
    );
    assert_eq!(
        code(&run(&[
            "detect",
            fixture().to_str().unwrap(),
            "--max-bytes",
            "999999999999"
        ])),
        2
    );
}

#[cfg(unix)]
#[test]
fn symlink_input_is_rejected() {
    let dir = scratch("symlink-in");
    let link = dir.join("link.lua");
    std::os::unix::fs::symlink(fixture(), &link).expect("symlink");
    let o = run(&["detect", link.to_str().unwrap()]);
    assert_eq!(code(&o), 3);
    let _ = fs::remove_dir_all(dir);
}

#[cfg(unix)]
#[test]
fn symlink_output_is_refused() {
    let dir = scratch("symlink-out");
    let target = dir.join("victim.txt");
    fs::write(&target, "do not overwrite").unwrap();
    let link = dir.join("out.lua");
    std::os::unix::fs::symlink(&target, &link).expect("symlink");
    let o = run(&[
        "deobfuscate",
        fixture().to_str().unwrap(),
        "--out",
        link.to_str().unwrap(),
    ]);
    assert_eq!(code(&o), 2);
    assert_eq!(fs::read_to_string(&target).unwrap(), "do not overwrite");
    let _ = fs::remove_dir_all(dir);
}

#[test]
fn output_path_traversal_is_refused() {
    let o = run(&[
        "deobfuscate",
        fixture().to_str().unwrap(),
        "--out",
        "../escape.lua",
    ]);
    assert_eq!(code(&o), 2);
}

#[test]
fn same_input_and_output_is_refused() {
    let f = fixture();
    let o = run(&[
        "deobfuscate",
        f.to_str().unwrap(),
        "--out",
        f.to_str().unwrap(),
    ]);
    assert_eq!(code(&o), 2);
}

#[test]
fn directory_input_is_rejected() {
    let dir = scratch("dir-in");
    let o = run(&["detect", dir.to_str().unwrap()]);
    assert_eq!(code(&o), 3);
    let _ = fs::remove_dir_all(dir);
}

#[test]
fn malformed_input_exits_4_without_writing() {
    let dir = scratch("malformed");
    let input = dir.join("bad.lua");
    fs::write(&input, "local s = \"never closed\n").unwrap();
    let out = dir.join("out.lua");
    let o = run(&[
        "deobfuscate",
        input.to_str().unwrap(),
        "--out",
        out.to_str().unwrap(),
    ]);
    assert_eq!(code(&o), 4);
    assert!(!out.exists());
    let _ = fs::remove_dir_all(dir);
}
