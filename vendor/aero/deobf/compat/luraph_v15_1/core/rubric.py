"""
Rubric for picking the main result between the two artifacts a v15 run makes:

  * the behaviour trace: what the script did against the offline sandbox
    (one execution path, everything after a failure is missing);
  * the devirtualized output: the VM's bytecode lifted back to Luau (the
    whole program, including code that never ran).

Both files are always kept beside the main result; the rubric only decides
which one is the main result, and writes its reasoning to <name>.rubric.txt.

GATES (checked first, in order)
  1. complete lift: devirtualized output with no stubs, no undecoded
     constants, no calls of nil and no runtime functions left encrypted is
     the original program -> devirtualized output
  2. failed run: the trace ended in an error, an endless loop, a timeout or
     the budget, or an anti-tamper trap fired (the payload after it never
     ran), and there is devirtualized output -> devirtualized output
  3. otherwise the higher score wins (ties: the trace)

SCORES (0-100, shown for both artifacts)
  trace         completion 40   finished 40, still running 30, endless loop /
                                budget / timeout 12, error 0; trap -20
                substance  30   share of real statements vs sandbox notes
                volume     30   recorded code lines, log scale (100+ = full)
  devirtualized coverage   50   1 - (stubs + undecoded/4 + nil calls/2 +
                                runtime functions/2) / (functions + stubs)
                substance  30   no calls of nil 15, string literals up to 15
                volume     20   code lines, log scale (50+ = full)
"""
import math
import re

STUB_RE = re.compile(r'error\("devirt:')
UNDECODED_RE = re.compile(r"constant not decoded")
RUNTIME_RE = re.compile(r"Luraph runtime function, not devirtualized")
STRING_RE = re.compile(r'"(?:[^"\\\n]|\\.)+"')


def _code_lines(text):
    return [ln for ln in (text or "").splitlines()
            if ln.strip() and not ln.strip().startswith("--")
            and not re.match(r"^\s*[\d:,]+\s*$", ln)]     # trace location markers


def _log_scale(n, full, points):
    return points * min(1.0, math.log10(1 + n) / math.log10(1 + full))


def _status(body):
    m = re.search(r"-- run status: ([^\n]*)", body or "")
    return m.group(1).strip() if m else ""


def score_trace(body, rendered, traps=0):
    """-> (score, reasons, failed). body: raw trace with the `-- run status:`
    line; rendered: the readable trace; traps: anti-tamper functions disabled."""
    reasons = []
    status = _status(body)
    low = status.lower()
    if low.startswith("finished") or low == "ok":
        completion, failed = 40.0, False
    elif "yield" in low or "wait" in low or "running" in low or "suspended" in low:
        completion, failed = 30.0, False
    elif any(w in low for w in ("budget", "timed out", "timeout", "endless loop", "aborted")):
        completion, failed = 12.0, True
    else:
        completion, failed = 0.0, True
    reasons.append("completion %.0f/40 (run status: %s)" % (completion, status or "unknown"))
    if traps:
        completion -= 20.0
        failed = True
        reasons.append("anti-tamper trap fired (%d function(s) disabled; the run past it is incomplete): -20" % traps)
    lines = _code_lines(rendered)
    if not lines:
        # nothing recorded is not a usable result, whatever the status says
        failed = True
        reasons.append("the trace recorded no statements: counts as a failed run")
    if lines:
        weak = sum(1 for ln in lines if "<unknown" in ln or "--[[" in ln)
        substance = 30.0 * (1 - weak / len(lines))
    else:
        substance = 0.0
    reasons.append("substance %.1f/30" % substance)
    volume = _log_scale(len(lines), 100, 30.0)
    reasons.append("volume %.1f/30 (%d code lines)" % (volume, len(lines)))
    return max(0.0, completion + substance + volume), reasons, failed


def score_devirt(text):
    """-> (score, reasons, complete)."""
    if not text or not text.strip():
        return 0.0, ["no devirtualized output"], False
    reasons = []
    lines = _code_lines(text)
    functions = len(re.findall(r"\bfunction\b", text))
    stubs = len(STUB_RE.findall(text))
    undecoded = len(UNDECODED_RE.findall(text))
    nil_calls = text.count("(nil)(")
    runtime = len(RUNTIME_RE.findall(text))
    units = max(1, functions + stubs)
    bad = stubs + 0.25 * undecoded + 0.5 * nil_calls + 0.5 * runtime
    coverage = 50.0 * max(0.0, 1 - bad / units)
    complete = stubs == 0 and undecoded == 0 and nil_calls == 0 and runtime == 0
    reasons.append("coverage %.1f/50 (%d functions, %d stubs, %d undecoded constants, %d calls of nil, "
                   "%d runtime functions left encrypted)" % (coverage, functions, stubs, undecoded, nil_calls, runtime))
    strings = len(STRING_RE.findall(text))
    substance = (15.0 if nil_calls == 0 else 0.0) + 15.0 * min(1.0, strings / 10.0)
    reasons.append("substance %.1f/30 (%d string literals)" % (substance, strings))
    volume = _log_scale(len(lines), 50, 20.0)
    reasons.append("volume %.1f/20 (%d code lines)" % (volume, len(lines)))
    return coverage + substance + volume, reasons, complete


def choose(trace_score, trace_failed, devirt_score, devirt_complete, has_devirt):
    """-> ('devirt' | 'trace', the rule that decided)."""
    if not has_devirt:
        return "trace", "no devirtualized output"
    if devirt_complete:
        return "devirt", "gate 1: complete lift (the devirtualized output is the whole program)"
    if trace_failed:
        return "devirt", "gate 2: the run failed, so the devirtualized output shows what the trace cannot"
    if devirt_score > trace_score:
        return "devirt", "gate 3: higher score"
    return "trace", "gate 3: higher score"


def report(choice, rule, trace_score, trace_reasons, devirt_score, devirt_reasons):
    out = ["Result rubric (both artifacts are kept beside the main result)", ""]
    out.append("behaviour trace: %.1f / 100" % trace_score)
    out += ["  - " + r for r in trace_reasons]
    out.append("devirtualized:   %.1f / 100" % devirt_score)
    out += ["  - " + r for r in devirt_reasons]
    out.append("")
    out.append("main result: %s" % ("devirtualized output" if choice == "devirt" else "behaviour trace"))
    out.append("decided by:  %s" % rule)
    return "\n".join(out) + "\n"
