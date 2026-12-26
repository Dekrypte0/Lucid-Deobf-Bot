//! `bypassx-deobf` command-line interface.
//!
//! Exit codes: 0 ok, 2 usage/unsafe path, 3 input rejected, 4 malformed or
//! output too large, 5 I/O error.

use bypassx_engine::detect::detect;
use bypassx_engine::error::EngineError;
use bypassx_engine::io_guard::{
    read_input, write_output, DEFAULT_MAX_INPUT_BYTES, HARD_MAX_INPUT_BYTES, MAX_OUTPUT_BYTES,
};
use bypassx_engine::lua_rewrite::rewrite;
use bypassx_engine::report::{detection_json, rewrite_json};
use std::path::PathBuf;
use std::process::ExitCode;

const VERSION: &str = env!("CARGO_PKG_VERSION");

const HELP: &str = "\
bypassx-deobf — static Lua/Luau deobfuscation engine (never executes input)

USAGE:
    bypassx-deobf --version
    bypassx-deobf detect <input> [--max-bytes N]
    bypassx-deobf deobfuscate <input> --out <file> [--max-bytes N]

OPTIONS:
    --out, -o <file>    where to write the rewritten Lua source (refuses symlinks)
    --max-bytes <N>     input size cap (default 8388608, max 67108864)
";

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    match run(&args) {
        Ok(()) => ExitCode::SUCCESS,
        Err(e) => {
            eprintln!("bypassx-deobf: error: {e}");
            ExitCode::from(e.exit_code())
        }
    }
}

fn run(args: &[String]) -> Result<(), EngineError> {
    match args.first().map(String::as_str) {
        None => Err(EngineError::Usage("no command given (try --help)".into())),
        Some("-h") | Some("--help") => {
            print!("{HELP}");
            Ok(())
        }
        Some("-V") | Some("--version") => {
            println!("bypassx-deobf {VERSION}");
            Ok(())
        }
        Some("detect") => cmd_detect(&args[1..]),
        Some("deobfuscate") => cmd_deobfuscate(&args[1..]),
        Some(other) => Err(EngineError::Usage(format!("unknown command: {other}"))),
    }
}

struct Opts {
    input: PathBuf,
    out: Option<PathBuf>,
    max_bytes: u64,
}

fn parse_opts(args: &[String], need_out: bool) -> Result<Opts, EngineError> {
    let mut input: Option<PathBuf> = None;
    let mut out: Option<PathBuf> = None;
    let mut max_bytes = DEFAULT_MAX_INPUT_BYTES;
    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--out" | "-o" => {
                i += 1;
                let v = args
                    .get(i)
                    .ok_or_else(|| EngineError::Usage("--out needs a value".into()))?;
                out = Some(PathBuf::from(v.clone()));
            }
            "--max-bytes" => {
                i += 1;
                let v = args
                    .get(i)
                    .ok_or_else(|| EngineError::Usage("--max-bytes needs a value".into()))?;
                let n: u64 = v
                    .parse()
                    .map_err(|_| EngineError::Usage("--max-bytes must be an integer".into()))?;
                if n == 0 || n > HARD_MAX_INPUT_BYTES {
                    return Err(EngineError::Usage(format!(
                        "--max-bytes must be between 1 and {HARD_MAX_INPUT_BYTES}"
                    )));
                }
                max_bytes = n;
            }
            flag if flag.starts_with('-') => {
                return Err(EngineError::Usage(format!("unknown option: {flag}")));
            }
            path => {
                if input.is_some() {
                    return Err(EngineError::Usage("only one input file is allowed".into()));
                }
                input = Some(PathBuf::from(path.to_string()));
            }
        }
        i += 1;
    }
    let input = input.ok_or_else(|| EngineError::Usage("missing input file".into()))?;
    if need_out && out.is_none() {
        return Err(EngineError::Usage(
            "deobfuscate requires --out <file>".into(),
        ));
    }
    Ok(Opts {
        input,
        out,
        max_bytes,
    })
}

fn cmd_detect(args: &[String]) -> Result<(), EngineError> {
    let opts = parse_opts(args, false)?;
    let src = read_input(&opts.input, opts.max_bytes)?;
    println!("{}", detection_json(&detect(&src)));
    Ok(())
}

fn cmd_deobfuscate(args: &[String]) -> Result<(), EngineError> {
    let opts = parse_opts(args, true)?;
    let out = opts.out.as_ref().expect("checked by parse_opts");
    if out == &opts.input {
        return Err(EngineError::Usage(
            "output path must differ from input path".into(),
        ));
    }
    let src = read_input(&opts.input, opts.max_bytes)?;
    let detection = detect(&src);
    let (rewritten, stats) = rewrite(&src, MAX_OUTPUT_BYTES)?;
    write_output(out, &rewritten)?;
    println!(
        "{}",
        rewrite_json(src.len(), rewritten.len(), &detection, &stats)
    );
    Ok(())
}
