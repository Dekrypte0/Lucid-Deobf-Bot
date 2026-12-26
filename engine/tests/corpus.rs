//! Runs the engine over the pinned third-party corpus (see tests/corpus/manifest.json).
//! Assertions are deliberately weak where the engine cannot yet recover a sample.
//! Semantic checks (differential runs) live in scripts/differential, not here.

use std::fs;
use std::path::PathBuf;
use std::process::{Command, Output};

const BIN: &str = env!("CARGO_BIN_EXE_bypassx-deobf");

/// (file, expected detection primary). `None` means no family is reported.
const SAMPLES: &[(&str, Option<&str>)] = &[
    ("77f-hello-src.lua", Some("77fuscator")),
    ("77f-bench-src.lua", Some("77fuscator")),
    ("77f-hello-obf.lua", Some("77fuscator")),
    ("77f-bench-obf.lua", Some("77fuscator")),
    ("ironveil-obf.lua", Some("ironveil")),
    ("ironveil-deobf-reference.lua", None),
];

fn corpus(file: &str) -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("tests/corpus")
        .join(file)
}

fn run_clean(args: &[&str]) -> Output {
    Command::new(BIN)
        .args(args)
        .env_clear()
        .output()
        .expect("spawn")
}

fn scratch(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("bypassx-corpus-{}-{name}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).expect("mkdir");
    dir
}

#[test]
fn detection_matches_manifest() {
    for (file, expected) in SAMPLES {
        let o = run_clean(&["detect", corpus(file).to_str().unwrap()]);
        assert_eq!(o.status.code(), Some(0), "{file}: detect failed");
        let s = String::from_utf8_lossy(&o.stdout);
        match expected {
            Some(fam) => assert!(
                s.contains(&format!("\"primary\":\"{fam}\"")),
                "{file}: expected primary {fam}, got {s}"
            ),
            None => assert!(
                s.contains("\"primary\":null"),
                "{file}: expected no family, got {s}"
            ),
        }
    }
}

#[test]
fn every_corpus_sample_is_processed_without_crashing() {
    let dir = scratch("all");
    for (file, _) in SAMPLES {
        let out = dir.join(format!("out-{file}"));
        let o = run_clean(&[
            "deobfuscate",
            corpus(file).to_str().unwrap(),
            "--out",
            out.to_str().unwrap(),
        ]);
        assert_eq!(
            o.status.code(),
            Some(0),
            "{file}: exit {:?}, stderr: {}",
            o.status.code(),
            String::from_utf8_lossy(&o.stderr)
        );
        let meta = fs::metadata(&out).expect("output written");
        assert!(meta.len() > 0, "{file}: empty output");
        let report = String::from_utf8_lossy(&o.stdout);
        assert!(report.contains("\"verified\":false"), "{file}: {report}");
    }
    let _ = fs::remove_dir_all(dir);
}

#[test]
fn plain_source_is_left_unchanged() {
    // No escapes, no string.char: the rewriter must be the identity on this file.
    let dir = scratch("identity");
    let out = dir.join("out.lua");
    let src = corpus("77f-hello-src.lua");
    let o = run_clean(&[
        "deobfuscate",
        src.to_str().unwrap(),
        "--out",
        out.to_str().unwrap(),
    ]);
    assert_eq!(o.status.code(), Some(0));
    assert_eq!(fs::read(&src).unwrap(), fs::read(&out).unwrap());
    let _ = fs::remove_dir_all(dir);
}

#[test]
fn obfuscated_escapes_are_decoded() {
    // 77fuscator's VM output contains decimal escapes such as \116 and \98.
    let dir = scratch("escapes");
    let out = dir.join("out.lua");
    let o = run_clean(&[
        "deobfuscate",
        corpus("77f-hello-obf.lua").to_str().unwrap(),
        "--out",
        out.to_str().unwrap(),
    ]);
    assert_eq!(o.status.code(), Some(0));
    let report = String::from_utf8_lossy(&o.stdout);
    assert!(
        !report.contains("\"decoded_literals\":0"),
        "expected decoded escapes: {report}"
    );
    let _ = fs::remove_dir_all(dir);
}
