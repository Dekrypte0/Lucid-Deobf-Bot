import os
import shutil
import re
import sys
import time

import harness
import traceout as trace

HERE = os.path.dirname(os.path.abspath(__file__))
MAX_RERUNS = 12
SPIN_CHECKS = 24

def patch_spin(src):
    """Spin watchdog (envlog's --cfg spin): every VM dispatch loop head counts
    steps in __SPIN.n and calls __SPIN.f() every __SPIN.step of them. Table
    operations only, plus that rare call (no locals: see patch_entries)."""
    inj = "__SPIN.n=__SPIN.n+1;if __SPIN.n>=__SPIN.step then __SPIN.f()end;"
    out = re.sub(
        r"while true do (?:[A-Za-z_][A-Za-z0-9_]*\[\d+\]=[A-Za-z_][A-Za-z0-9_]*;\s*)?(?:local )?[A-Za-z_][A-Za-z0-9_]*(?:,[A-Za-z_][A-Za-z0-9_]*)*=(?:[A-Za-z_][A-Za-z0-9_]*,)?\(?[A-Za-z_][A-Za-z0-9_]*\[[A-Za-z_][A-Za-z0-9_]*\]\)?;?(?=\s*(?:if|local)\b)",
        lambda m: (m.group(0) if m.group(0).endswith(";") else m.group(0) + ";") + inj,
        src,
    )
    out = re.sub(
        r"repeat (?:[A-Za-z_][A-Za-z0-9_]*\[\d+\]=[A-Za-z_][A-Za-z0-9_]*;\s*)?(?:local )?[A-Za-z_][A-Za-z0-9_]*(?:,[A-Za-z_][A-Za-z0-9_]*)*=(?:[A-Za-z_][A-Za-z0-9_]*,)?\(?[A-Za-z_][A-Za-z0-9_]*\[[A-Za-z_][A-Za-z0-9_]*\]\)?;?(?=\s*(?:if|local)\b)",
        lambda m: (m.group(0) if m.group(0).endswith(";") else m.group(0) + ";") + inj,
        out,
    )
    return out

def patch_chunk(src, tmpdir):
    """Instrument a loadstring'd VM chunk like the main script."""
    path = os.path.join(tmpdir, "_chunk_%s.luau" % harness.chunk_key(src))
    with open(path, "w", encoding="latin-1", newline="") as f:
        f.write(src)
    try:
        out = patch_entries(src, path)
        return out
    except Exception as e:  
        print("[!] could not instrument chunk (%s)" % e, file=sys.stderr)
        return src
    finally:
        os.remove(path)

L2_PREFIX = "@2:"


def _l2_capture_code(f2, f1):
    """Luraph v15.2 curries its proto maker one level deeper:
    `maker(vmobj, arrays...) -> function(H, A, p, v) -> function(...)`. The
    middle function's parameters are per-closure values the interpreter needs
    (A: the upvalue list; H, p: numeric keys that decrypt nested protos'
    bytecode in place). They are not parameters of the outer maker, so the
    maker-level capture misses them: record them on the VM closure's first
    entry under `@2:<name>` (a prefix no Luau name can collide with). Names
    the middle function redeclares as locals are skipped (the interpreter sees
    the local, not the parameter)."""
    if not f1 or not (f1.get("body") or {}).get("body"):
        return None
    params = [a["name"] for a in (f2.get("args") or []) if a.get("name") and a["name"] != "..."]
    shadowed = set()
    for st in (f2.get("body") or {}).get("body") or []:
        if st.get("type") == "AstStatLocal":
            shadowed.update(v["name"] for v in st.get("vars") or [])
    names = [n for n in dict.fromkeys(params) if n not in shadowed]
    if not names:
        return None
    sets = "".join('__c["%s%s"]=%s;' % (L2_PREFIX, n, n) for n in names)
    return ('if __PA and __pv then local __c=__PA[__pv];if __c and __c["%sdone"]==nil then '
            '__c["%sdone"]=true;%s end end;' % (L2_PREFIX, L2_PREFIX, sets))


def patch_entries(source, path):
    """Give every VM closure an entry hook. It only uses table operations (no
    calls, no locals), so the stack looks exactly as it would without it: it numbers
    protos in first-entry order, logs recent entries and returns early for the
    protos listed in __SKIPP."""
    from obfuscators.luraph_v15 import vmmap
    root = vmmap.load_ast(path)
    lines = source.split("\n")
    edits = []
    for l1, c1, pv in vmmap.closure_entries(root):

        k = "(%s or __PID)" % pv
        edits.append((l1, c1, ("if not __PID[{k}] then __PID.n=__PID.n+1;__PID[{k}]=__PID.n;end;"
                               "if __PARG1 and not __PARG1[__PID[{k}]] and type((...))==\"number\" then __PARG1[__PID[{k}]]=(...) end;"
                               "__ENT.n=__ENT.n+1;__ENT[__ENT.n%64]=__PID[{k}];__PLAST[__PID[{k}]]=__ENT.n;"
                               "if __SKIPP[__PID[{k}]] then return end;").format(k=k)))

    tag = harness.chunk_key(source)
    for info in vmmap.maker_info(root):
        (l2, c2), var, pv = info["at"], info["var"], info["proto"]
        c3 = info.get("curried3")
        if c3:
            f3, f2, f1 = c3["f3"], c3["f2"], c3.get("f1")
            f3_l0, f3_c0, _, _ = vmmap.loc(f3["body"]["body"][0])
            f3_params = list(dict.fromkeys(
                a["name"] for a in (f3.get("args") or []) if a.get("name") and a["name"] != "..."
            ))
            f3_cap = ",".join("%s=%s" % (nm, nm) for nm in f3_params)
            head_code = ("local __pv={%s};if __PA and __PA.n<8192 then __PA.n=__PA.n+1;"
                         "__PA[__pv]={__seq=__PA.n,__maker=\"%s@%d,%d\",%s} end;"
                         % (f3_cap, tag, l2, c2, f3_cap))
            edits.append((f3_l0, f3_c0, head_code))
            l2_code = _l2_capture_code(f2, f1)
            if l2_code:
                f1_l0, f1_c0, _, _ = vmmap.loc(f1["body"]["body"][0])
                edits.append((f1_l0, f1_c0, l2_code))
            if c3.get("kind") == "named":
                r1_l, r1_c, _, _ = vmmap.loc(c3["retStmt"])
                r2_l, r2_c, _, _ = vmmap.loc(c3["f2Ret"])
                u_name, z_name = c3["uName"], c3["zName"]
                edits.append((r1_l, r1_c, "__PF[%s]=__pv;__PK[__pv]=%s;" % (u_name, u_name)))
                edits.append((r2_l, r2_c, "__PF[%s]=__pv;__PK[__pv]=%s;" % (z_name, z_name)))
            else:
                fn_l1, fn_c1, fn_l2, fn_c2 = vmmap.loc(f2)
                edits.append((fn_l1, fn_c1, "(function(__mk)__PF[__mk]=__pv;__PK[__pv]=__mk;return __mk end)("))
                edits.append((fn_l2, fn_c2, ")"))
                if f1:
                    f1_l1, f1_c1, f1_l2, f1_c2 = vmmap.loc(f1)
                    edits.append((f1_l1, f1_c1, "(function(__fn)__PF[__fn]=__pv;return __fn end)("))
                    edits.append((f1_l2, f1_c2, ")"))
            continue
        code = " __PF[%s]=%s " % (var, info.get("pf_key", pv))

        cap = "".join("__PA[%s].%s=%s;" % (pv, nm, nm) for nm in info["captures"])

        code += ("if __PA and not __PA[%s] then __PA[%s]={};__PA.n=__PA.n+1;__PA[%s].__seq=__PA.n;"
                 "__PA[%s].__maker=\"%s@%d,%d\";__PK[%s]=%s;%s end "
                 % (pv, pv, pv, pv, tag, l2, c2, info.get("pf_key", pv), var, cap))
        edits.append((l2, c2, code))
    for l, c, code in sorted(edits, reverse=True):
        lines[l] = lines[l][:c] + code + lines[l][c:]
    return "\n".join(lines)

def devirtualize(job, ppath, dpath, cfg, rerun, chunk_paths=(), live=None):
    """Lift the captured protos; constants that only Luraph's lazy decoder can
    produce (code that never ran) are requested from further runs. With a
    live harness (`live()` -> fetch function, while the long-lived harness
    made the current dump) the walks ask for them right away (a chain of
    constants, each needed to find the next, then takes one round instead
    of one round per link)."""
    from obfuscators.luraph_v15 import devirt
    args = job.args
    requested = set()
    last_bufs = ""
    text = None
    rounds = args.devirt_rounds
    limit = max(0, getattr(args, "devirt_time", 600) or 0)
    best = None

    quick = not os.environ.get("DEVIRT_FULL_ROUNDS")
    cache = devirt.WalkCache()
    t0 = time.time()
    last_errors = None
    for rnd in range(1, rounds + 1):
        t1 = time.time()

        if quick and (last_errors == 0 or (rnd == 1 and (live and live()) is not None)):
            full = True
        else:
            full = not quick

        if not full and quick:
            stats, reqs, bufs = devirt.run_big_stack(devirt.collect_requests, job.source_path, ppath, chunk_paths, cache,
                                                     live and live())
            last_errors = stats.get("errors", 0)
            new = reqs - requested
            print("[*] devirt round %d: %d functions (%d walked), %d unlifted blocks, %d new constant requests%s "
                  "(%.1fs)" % (rnd, stats["functions"], stats["walked"], stats["errors"], len(new),
                               " (%d decoded live)" % stats["fetched"] if stats.get("fetched") else "",
                               time.time() - t1), file=sys.stderr)
            if os.environ.get("DEVIRT_REQS"):
                for rq in sorted(new):
                    print("[*]     request %s" % rq, file=sys.stderr)
            if (not new and (not (requested | reqs) or devirt.same_patches(last_bufs, bufs))) or rnd == rounds:
                full = True
        if full:
            print("[*] devirtualizing (round %d)..." % rnd, file=sys.stderr)
            t1 = time.time()
            text, stats, reqs, bufs = devirt.run_big_stack(devirt.lift_program, job.source_path, ppath, chunk_paths,
                                                           live and live())
            new = reqs - requested
            # a later round can lift less than an earlier one (e.g. once the
            # long-lived harness dies, re-runs no longer hold the constants
            # it decoded live): keep the best lift, not just the last
            quality = (stats["errors"] + stats["fallbacks"], -stats["functions"])
            if best is None or quality < best[0]:
                best = (quality, text, rnd)
            print("[*]   %d functions, %d unlifted blocks, %d unstructured jumps, %d new constant requests (%.1fs)"
                  % (stats["functions"], stats["errors"], stats["fallbacks"], len(new), time.time() - t1),
                  file=sys.stderr)
            if (not new and (not (requested | reqs) or devirt.same_patches(last_bufs, bufs))) or rnd == rounds:
                break
            if limit and (time.time() - t0) + (time.time() - t1) > limit:
                # another constant run + full lift would pass --devirt-time:
                # keep this lift (it is complete apart from the constants
                # still missing; the rubric judges whether that is enough)
                print("[*]   lift time limit (%ds) reached after %d round(s): stopping "
                      "(%d constant request(s) left; raise --devirt-time to continue)"
                      % (limit, rnd, len(new)), file=sys.stderr)
                break
            if quick:
                print("[*]   the full lift needs more constants: continuing with full lifts", file=sys.stderr)
                quick = False
        requested |= reqs
        last_bufs = bufs
        c = dict(cfg)
        c["force_req"] = ";".join(sorted(requested))

        c["force_buf"] = bufs
        t1 = time.time()
        body, err = rerun(c)
        if os.environ.get("DEVIRT_TIMING"):
            print("[*]   constant run %.1fs (total %.0fs)" % (time.time() - t1, time.time() - t0), file=sys.stderr)
        if body is None:
            print("[!] constant request run failed: " + err[-500:], file=sys.stderr)
            break
        m = re.search(re.escape(harness.mark("PROTOS ")) + r"([^\n]*)\n", body)
        if not m or m.group(1).startswith("error:"):
            print("[!] constant request run gave no protos", file=sys.stderr)
            break
        with open(ppath, "w", encoding="utf-8", newline="\n") as f:
            f.write(m.group(1))
    if best is not None and best[1] is not text:
        print("[*]   keeping the round %d lift (%d unlifted blocks/jumps, %d functions): later rounds lifted less"
              % (best[2], best[0][0], -best[0][1]), file=sys.stderr)
        text = best[1]
    header = job.credit_header()
    prefix = (header + "\n") if header else ""
    if text is None:
        # every round failed before the first full lift (the "constant request
        # run failed" path breaks out with text still None): finish_text(None)
        # used to crash with a TypeError that hid the real error
        sys.exit("[!] no devirtualized output was produced: the constant-request run failed "
                 "before the first full lift (see the error above); re-run with "
                 "DEVIRT_FULL_ROUNDS=1 to lift the first round without extra constant runs")
    job.write(dpath, prefix + devirt.finish_text(text) + "\n")

def run(job):
    """The whole Luraph pipeline; returns the result file's path."""
    args = job.args
    devirt_on = not args.no_devirt
    source = job.source
    try:
        patched = source if args.no_hooks else patch_entries(source, job.source_path)
    except SyntaxError as e:
        sys.exit("[!] the input is %s: the file is damaged (truncated, or mangled by a paste/upload); "
                 "nothing to run" % e)
    cache_path = harness.load_p2d_cache(job.input, args.studio)
    runner = harness.Runner(job)
    bridge = runner.bridge

    skip = []

    spin = not os.environ.get("DEOB_SPIN_LATE")
    if spin:
        patched = patch_spin(patched)
    chunks = {}
    raw_chunks = {}
    body = None
    trapped = None
    cfg = None
    spin_checks = SPIN_CHECKS
    for attempt in range(1, args.max_runs + 1):

        cfg = {"time_budget": args.budget, "dump_strings": args.strings, "executor": args.executor,
               "skip_protos": skip}
        if args.input_text is not None:
            cfg["input_text"] = args.input_text
        if args.no_fold:
            cfg["fold"] = False
        if devirt_on:
            cfg["devirt"] = True
        if spin:
            cfg["spin"] = spin_checks
        # user --cfg wins (e.g. --cfg spin=N to give a slow decoder longer)
        harness.user_cfg(args, cfg)
        print("[*] tracing %s (run %d)..." % (job.input, attempt), file=sys.stderr)
        body, err = runner.run(patched, cfg, chunks)
        if body is None and not spin and err.startswith("timed out") and not bridge:

            print("[*] the script never finished; re-running with a spin watchdog", file=sys.stderr)
            spin = True
            patched = patch_spin(patched)
            chunks = {k: patch_spin(v) for k, v in chunks.items()}
            cfg.setdefault("spin", spin_checks)
            body, err = runner.run(patched, cfg, chunks)
        if body is None:
            harness.save_raw(args.raw)
            runner.finish()
            sys.exit("[!] " + err)
        body = harness.take_p2d(body, cache_path, bridge is not None)
        found, body = harness.take_chunks(body)
        added = 0
        for key, src in found:
            if key not in chunks and args.no_hooks:
                chunks[key] = src
            elif key not in chunks:
                raw_chunks[key] = src
                chunks[key] = patch_chunk(src, job.outdir)
                if spin:
                    chunks[key] = patch_spin(chunks[key])
                added += 1
        if added:
            print("[*] script loadstring'd %d new VM chunk(s); instrumenting and re-running" % added, file=sys.stderr)
            continue
        trig = re.search(re.escape(harness.mark("TRIGGER ")) + r"(\d+)", body)
        if trapped is not None and trace.stmt_count(body) < trace.stmt_count(trapped[0]):

            print("[*] disabling function #%d made the script stop earlier: it is the script's own "
                  "crash check; keeping run %d" % (skip[-1], attempt - 1), file=sys.stderr)
            body, harness.LAST_RAW[0] = trapped
            skip.pop()
            break
        if not trig:
            break
        trapped = (body, harness.LAST_RAW[0])
        pid = int(trig.group(1))
        if pid in skip:
            print("[!] anti-tamper trigger %d fired again; giving up on reruns" % pid, file=sys.stderr)
            break
        print("[*] anti-tamper trap reached through function #%d; disabling it and re-running" % pid,
              file=sys.stderr)
        skip.append(pid)

    run_text = harness.trace_text(body)     
    body = harness.p2d_miss(body, cache_path)
    if not devirt_on:
        runner.finish()
    harness.save_raw(args.raw)
    body = re.sub(re.escape(harness.mark("TRIGGER ")) + r"\d+\n?", "", body)
    protos_json, body = trace.take_line(body, "PROTOS")
    force, body = trace.take_line(body, "FORCE")
    if force is not None and devirt_on:
        print("[*] constants decoded on request: " + force, file=sys.stderr)
    unscrambled, body = trace.take_line(body, "UNSCRAMBLED")
    if unscrambled is not None and devirt_on:
        print("[*] %s function(s) scrambled by the script's LPH_CRASH(): dumped as they were "
              "when first created" % unscrambled, file=sys.stderr)
    body, strings = trace.take_strings(body)

    notes = ["anti-tamper trap functions disabled: %s" % ", ".join("#%d" % p for p in skip)] if skip else []
    text = trace.header(job.input, notes) + body

    def write_trace():
        job.write(job.trace_path, trace.render(text, args))

    # the trace is always kept: the rubric below may pick it, and it stays
    # beside the devirtualized output either way
    write_trace()
    provisional = getattr(job, "provisional", None)
    if provisional and not args.debug:
        # until the rubric picks the main result, the trace stands in for it:
        # if the process dies during the lift the caller still gets a file
        try:
            stem, ext = os.path.splitext(provisional)
            for dest in (provisional, stem + ".trace" + (ext or ".lua")):
                shutil.copyfile(job.trace_path, dest)
        except OSError as e:
            print("[!] could not write the provisional result: %s" % e, file=sys.stderr)
    if strings is not None:
        job.write(job.path(".strings.txt"), strings)
    dpath = job.path(".devirt.luau")
    if protos_json is not None:
        ppath = job.path(".protos.json")
        if protos_json.startswith("error:"):
            print("[!] proto capture failed: " + protos_json, file=sys.stderr)
        else:
            job.write(ppath, protos_json)
            if devirt_on:

                chunk_paths = [job.write(job.path(".chunk_%s.luau" % key), src, encoding="latin-1")
                               for key, src in raw_chunks.items()]
                try:
                    lift(job, runner, patched, cfg, chunks, run_text, ppath, dpath, chunk_paths)
                except (Exception, SystemExit) as e:
                    # a lifter failure must not cost the run its result
                    print("[!] devirtualization failed: %s: %s" % (type(e).__name__, e), file=sys.stderr)
                    if os.environ.get("DEVIRT_TB"):
                        import traceback
                        traceback.print_exc()
    runner.finish()
    trace.status_line(body)
    return pick_result(job, body, skip, dpath if devirt_on else None)


def loader_stage_note(source, body):
    """A Luraph file whose VM entry is called with the chunk's own varargs
    (`...}, {}):mT(...)`) and that dies reading a nil argument is a later
    stage of a loader chain (e.g. JNKIE calls `loadstring(src)(payload)`):
    without the loader's arguments there is nothing to run or lift."""
    tail = source.rstrip()[-200:]
    if not re.search(r"\)\s*:\s*[A-Za-z_]\w*\(\s*\.\.\.\s*\)\s*;?\s*$", tail):
        return None
    m = re.search(r"-- run status: script error: ([^\n]*)", body or "")
    if not m or "got nil" not in m.group(1):
        return None
    return ("this file is a loader stage: its VM reads the arguments its loader passes "
            "(`(...)` at the end of the file) and they are missing here (%s). Deobfuscate the "
            "loader that calls it, or the payload it passes in." % m.group(1).strip())


def pick_result(job, body, skip, dpath):
    """Score the behaviour trace and the devirtualized output (core/rubric.py),
    return the better one as the main result and list every artifact on
    job.artifacts so the CLI keeps them beside it."""
    import rubric
    with open(job.trace_path, encoding="utf-8", errors="replace") as f:
        rendered = f.read()
    t_score, t_reasons, failed = rubric.score_trace(body, rendered, len(skip))
    lifted = ""
    if dpath and os.path.exists(dpath):
        with open(dpath, encoding="utf-8", errors="replace") as f:
            lifted = f.read()
    d_score, d_reasons, complete = rubric.score_devirt(lifted)
    choice, rule = rubric.choose(t_score, failed, d_score, complete, bool(lifted.strip()))
    rep = rubric.report(choice, rule, t_score, t_reasons, d_score, d_reasons)
    stage = loader_stage_note(job.source, body)
    if stage:
        print("[!] " + stage, file=sys.stderr)
        rep += "\nnote: " + stage + "\n"
    rpath = job.write(job.path(".rubric.txt"), rep)
    print("[*] rubric: trace %.1f, devirtualized %.1f -> %s (%s)" % (
        t_score, d_score, "devirtualized output" if choice == "devirt" else "behaviour trace", rule),
        file=sys.stderr)
    arts = [("trace", job.trace_path), ("rubric", rpath)]
    if lifted.strip():
        arts.append(("devirt", dpath))
    job.artifacts = arts
    return dpath if choice == "devirt" else job.trace_path

def lift(job, runner, patched, cfg, chunks, run_text, ppath, dpath, chunk_paths):
    """devirtualize() with its constant rounds answered by one long-lived
    harness (started now, so the script runs while round 1 walks); a fresh
    run per round if it fails or behaves differently."""
    args = job.args
    bridge = runner.bridge
    server = [None]
    synced = [False]    
    if not bridge and not os.environ.get("DEOB_NO_SERVE"):
        hs = harness.HarnessServer(runner.luau, patched, cfg, chunks)
        server[0] = hs
        first, err = hs.reply(args.timeout)
        server.append(True)
        if first is not None and harness.same_trace(harness.trace_text(first), run_text):
            synced[0] = True
        else:
            if first is None:
                print("[!] the long-lived harness failed: %s; running the script once per round instead" % err[-300:], file=sys.stderr)
            hs.close()
            server[0] = None    

    def live():
        hs = server[0]
        if hs is None or not synced[0] or os.environ.get("DEOB_NO_FETCH"):
            return None
        return lambda paths, bufs: hs.fetch(paths, bufs, args.timeout)

    def rerun(c):
        synced[0] = False
        if bridge:
            return runner.run(patched, c, chunks)
        hs = server[0]
        if hs is not None and not server[1]:
            server[1] = True
            first, err = hs.reply(args.timeout)
            if os.environ.get("DEOB_SERVE_DIFF") and first is not None:
                for nm, tx in (("run", run_text), ("served", harness.trace_text(first))):
                    with open(job.path(".serve_%s.txt" % nm), "w", encoding="utf-8") as f:
                        f.write(tx)
            if first is None or not harness.same_trace(harness.trace_text(first), run_text):
                print("[!] the long-lived harness %s; running the script once per round instead"
                      % ("failed: " + err[-300:] if first is None else "traced differently"),
                      file=sys.stderr)
                hs.close()
                hs = server[0] = None
        if hs is not None:
            res = hs.request(c, args.timeout)
            if res[0] is not None:
                synced[0] = True
                return res
            print("[!] the long-lived harness failed: %s; running the script once per round "
                  "instead" % res[1][-300:], file=sys.stderr)
            hs.close()
            server[0] = None
        return runner.run(patched, c, chunks)
    try:
        devirtualize(job, ppath, dpath, cfg, rerun, chunk_paths, live)
    except Exception as e:

        print("[!] devirtualization failed: %s: %s" % (type(e).__name__, e), file=sys.stderr)
        if os.environ.get("DEVIRT_TB"):
            import traceback
            traceback.print_exc()
    finally:
        if server[0] is not None:
            server[0].close()
