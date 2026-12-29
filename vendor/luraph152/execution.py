# ts a file that came from discord.gg/tbjBPTRnp
"""Bounded subprocess I/O and lifecycle management; independent of Lua/VM code."""

from dataclasses import dataclass
import math
import os
import queue
import signal
import subprocess
import threading
import time

CHUNK_SIZE = 65536
STDERR_TAIL = 8192


class ExecutionError(ValueError):
    """A machine-readable failure without command arguments or script contents."""

    def __init__(self, kind, message, *, elapsed=0, stdout_bytes=0, stderr_bytes=0):
        super().__init__(message)
        self.kind = kind
        self.elapsed = elapsed
        self.stdout_bytes = stdout_bytes
        self.stderr_bytes = stderr_bytes

    def diagnostics(self):
        return dict(
            kind=self.kind,
            elapsed_seconds=round(self.elapsed, 3),
            stdout_bytes=self.stdout_bytes,
            stderr_bytes=self.stderr_bytes,
        )

    @classmethod
    def from_diagnostics(cls, message, details):
        """Validate worker metadata before including it in a parent report."""
        kinds = (
            "timeout",
            "stdout-limit",
            "stderr-limit",
            "line-limit",
            "pipe-read",
            "pipe-write",
            "incomplete-output",
            "worker-failure",
        )
        if not isinstance(details, dict) or details.get("kind") not in kinds:
            raise ValueError("invalid execution diagnostics")
        elapsed = details.get("elapsed_seconds")
        counts = [details.get(name) for name in ("stdout_bytes", "stderr_bytes")]
        if (
            type(elapsed) not in (int, float)
            or not (0 <= elapsed <= 1000000000.0)
            or any(type(n) is not int or not (0 <= n <= 9223372036854775807) for n in counts)
        ):
            raise ValueError("invalid execution diagnostics")
        return cls(
            details["kind"],
            message,
            elapsed=elapsed,
            stdout_bytes=counts[0],
            stderr_bytes=counts[1],
        )


def terminate_process_tree(proc):
    """Best-effort fallback for a child that was not placed in an OS job/group."""
    if proc.poll() is not None:
        return
    if os.name == "nt":
        try:
            subprocess.run(
                ["taskkill", "/PID", str(proc.pid), "/T", "/F"],
                stdin=subprocess.DEVNULL,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                timeout=3,
                check=False,
            )
        except (OSError, subprocess.TimeoutExpired):
            pass
    if proc.poll() is None:
        try:
            proc.kill()
        except OSError:
            pass


class _WindowsJob:
    """Closing the job kills descendants, even if their direct parent exited."""

    def __init__(self, proc):
        import ctypes
        from ctypes import wintypes

        class BasicLimits(ctypes.Structure):
            _fields_ = [
                ("PerProcessUserTimeLimit", ctypes.c_longlong),
                ("PerJobUserTimeLimit", ctypes.c_longlong),
                ("LimitFlags", wintypes.DWORD),
                ("MinimumWorkingSetSize", ctypes.c_size_t),
                ("MaximumWorkingSetSize", ctypes.c_size_t),
                ("ActiveProcessLimit", wintypes.DWORD),
                ("Affinity", ctypes.c_size_t),
                ("PriorityClass", wintypes.DWORD),
                ("SchedulingClass", wintypes.DWORD),
            ]

        class IoCounters(ctypes.Structure):
            _fields_ = [
                (name, ctypes.c_ulonglong)
                for name in (
                    "ReadOperationCount",
                    "WriteOperationCount",
                    "OtherOperationCount",
                    "ReadTransferCount",
                    "WriteTransferCount",
                    "OtherTransferCount",
                )
            ]

        class ExtendedLimits(ctypes.Structure):
            _fields_ = [
                ("BasicLimitInformation", BasicLimits),
                ("IoInfo", IoCounters),
                ("ProcessMemoryLimit", ctypes.c_size_t),
                ("JobMemoryLimit", ctypes.c_size_t),
                ("PeakProcessMemoryUsed", ctypes.c_size_t),
                ("PeakJobMemoryUsed", ctypes.c_size_t),
            ]

        kernel = ctypes.WinDLL("kernel32", use_last_error=True)
        kernel.CreateJobObjectW.argtypes = [ctypes.c_void_p, wintypes.LPCWSTR]
        kernel.CreateJobObjectW.restype = wintypes.HANDLE
        kernel.SetInformationJobObject.argtypes = [
            wintypes.HANDLE,
            ctypes.c_int,
            ctypes.c_void_p,
            wintypes.DWORD,
        ]
        kernel.SetInformationJobObject.restype = wintypes.BOOL
        kernel.AssignProcessToJobObject.argtypes = [wintypes.HANDLE, wintypes.HANDLE]
        kernel.AssignProcessToJobObject.restype = wintypes.BOOL
        kernel.CloseHandle.argtypes = [wintypes.HANDLE]
        kernel.CloseHandle.restype = wintypes.BOOL
        handle = kernel.CreateJobObjectW(None, None)
        if not handle:
            raise ctypes.WinError(ctypes.get_last_error())
        try:
            limits = ExtendedLimits()
            limits.BasicLimitInformation.LimitFlags = 8192
            if not kernel.SetInformationJobObject(
                handle, 9, ctypes.byref(limits), ctypes.sizeof(limits)
            ):
                raise ctypes.WinError(ctypes.get_last_error())
            if not kernel.AssignProcessToJobObject(handle, wintypes.HANDLE(int(proc._handle))):
                raise ctypes.WinError(ctypes.get_last_error())
        except BaseException:
            kernel.CloseHandle(handle)
            raise
        self.kernel, self.handle = kernel, handle

    def close(self):
        if self.handle is not None:
            self.kernel.CloseHandle(self.handle)
            self.handle = None


class ProcessSession:
    """Drain both pipes with fixed memory, a wall deadline and tree cleanup.

The queue holds at most sixteen chunks. stderr is drained separately into
an 8 KiB tail; neither a quiet stdout nor a chatty stderr can deadlock read().
This is resource containment, not a sandbox for untrusted code.
"""

    def __init__(
        self,
        command,
        *,
        cwd,
        timeout,
        stdout_limit,
        stderr_limit=1048576,
        interactive=False,
    ):
        if not math.isfinite(timeout) or timeout <= 0:
            raise ValueError("process timeout must be a positive finite number")
        if any(type(limit) is not int or limit <= 0 for limit in (stdout_limit, stderr_limit)):
            raise ValueError("process output limits must be positive integers")
        self.command, self.cwd = command, cwd
        self.timeout, self.stdout_limit, self.stderr_limit = timeout, stdout_limit, stderr_limit
        self.interactive = interactive
        self.proc = None
        self._job = None
        self._timer = None
        self._threads = []
        self._failure = None
        self._closed = False
        self._lock = threading.Lock()
        self._kill_lock = threading.Lock()
        self._stop = threading.Event()
        self._stdout_done = threading.Event()
        self._stderr_done = threading.Event()
        self._output = queue.Queue(maxsize=16)
        self._stderr = bytearray()
        self.stdout_bytes = self.stderr_bytes = 0
        self.started = None

    @property
    def elapsed(self):
        return time.monotonic() - self.started if self.started is not None else 0

    @property
    def stderr(self):
        with self._lock:
            return bytes(self._stderr)

    @property
    def tree_isolated(self):
        return self._job is not None or os.name != "nt"

    def error(self, kind, message):
        return ExecutionError(
            kind,
            message,
            elapsed=self.elapsed,
            stdout_bytes=self.stdout_bytes,
            stderr_bytes=self.stderr_bytes,
        )

    def __enter__(self):
        if self.started is not None or self._closed:
            raise ValueError("a process session cannot be reused")
        self.started = time.monotonic()
        try:
            self.proc = subprocess.Popen(
                self.command,
                cwd=self.cwd,
                stdin=subprocess.PIPE if self.interactive else subprocess.DEVNULL,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                start_new_session=os.name != "nt",
            )
            if os.name == "nt":
                try:
                    self._job = _WindowsJob(self.proc)
                except OSError:
                    pass
            for name in ("stdout", "stderr"):
                thread = threading.Thread(
                    target=self._pump,
                    args=(name,),
                    daemon=True,
                    name="bounded-process-" + name,
                )
                thread.start()
                self._threads.append(thread)
            self._timer = threading.Timer(max(0, self.timeout - self.elapsed), self._expire)
            self._timer.daemon = True
            self._timer.start()
            return self
        except BaseException:
            self.close()
            raise

    def _terminate(self):
        with self._kill_lock:
            if self._job is not None:
                self._job.close()
            elif self.proc is not None:
                if os.name != "nt":
                    try:
                        os.killpg(self.proc.pid, signal.SIGKILL)
                    except OSError:
                        pass
                terminate_process_tree(self.proc)

    def _fail(self, kind, message):
        with self._lock:
            if self._failure is None:
                self._failure = self.error(kind, message)
        self._stop.set()
        self._terminate()

    def _expire(self):
        if not self._stop.is_set():
            self._fail("timeout", f"process exceeded {self.timeout:g}s wall-clock limit")

    def _pump(self, name):
        stream = getattr(self.proc, name)
        done = self._stdout_done if name == "stdout" else self._stderr_done
        limit = self.stdout_limit if name == "stdout" else self.stderr_limit
        try:
            while not self._stop.is_set():
                data = stream.read1(CHUNK_SIZE)
                if not data:
                    break
                with self._lock:
                    count = getattr(self, name + "_bytes") + len(data)
                    setattr(self, name + "_bytes", count)
                    if name == "stderr":
                        self._stderr.extend(data[-STDERR_TAIL:])
                        del self._stderr[:-STDERR_TAIL]
                if count > limit:
                    self._fail(name + "-limit", f"process {name} exceeded {limit} bytes")
                    break
                if name == "stdout":
                    while not self._stop.is_set():
                        try:
                            self._output.put(data, timeout=0.05)
                            break
                        except queue.Full:
                            continue
        except (OSError, ValueError) as exc:
            if not self._stop.is_set():
                self._fail("pipe-read", f"could not read process {name}: {exc}")
        finally:
            try:
                stream.close()
            except (OSError, ValueError):
                pass
            done.set()

    def check(self):
        with self._lock:
            failure = self._failure
        if failure is not None:
            raise failure
        if self.proc is None or self._closed:
            raise ValueError("process session is not active")
        if self.elapsed >= self.timeout:
            self._expire()
            with self._lock:
                failure = self._failure
            if failure is not None:
                raise failure
            raise ValueError("process session is not active")

    def read(self):
        """Return the next stdout chunk, or None only after both pipes and exit."""
        while True:
            self.check()
            try:
                return self._output.get(timeout=min(0.05, max(0.001, self.timeout - self.elapsed)))
            except queue.Empty:
                if self._stdout_done.is_set() and self._stderr_done.is_set():
                    if self.proc.poll() is not None:
                        self.check()
                        return None

    def send(self, data):
        self.check()
        if not self.interactive:
            raise ValueError("process stdin is not interactive")
        if len(data) > CHUNK_SIZE:
            raise ValueError("interactive command exceeds 64 KiB")
        try:
            self.proc.stdin.write(data)
            self.proc.stdin.flush()
        except (OSError, ValueError) as exc:
            self.check()
            raise self.error("pipe-write", "process closed its command pipe") from exc
        self.check()

    def call(self, fn, *args):
        """Bound host-I/O waiting by the session deadline, not a new timeout.

Python cannot cancel an arbitrary host function. Callers must give the
underlying I/O its own timeout; a timed-out helper remains a daemon.
"""
        self.check()
        result = queue.Queue(maxsize=1)

        def invoke():
            try:
                result.put((True, fn(*args)))
            except Exception as exc:
                result.put((False, exc))

        threading.Thread(target=invoke, daemon=True, name="bounded-process-host-io").start()
        while True:
            self.check()
            try:
                ok, value = result.get(timeout=0.05)
            except queue.Empty:
                continue
            self.check()
            if not ok:
                raise value
            return value

    def close(self):
        if self._closed:
            return
        self._closed = True
        if self._timer is not None:
            self._timer.cancel()
        self._stop.set()
        self._terminate()
        if self.proc is not None:
            try:
                self.proc.wait(timeout=3)
            except subprocess.TimeoutExpired:
                terminate_process_tree(self.proc)
                try:
                    self.proc.wait(timeout=1)
                except subprocess.TimeoutExpired:
                    pass
            if self.proc.stdin is not None:
                try:
                    self.proc.stdin.close()
                except (OSError, ValueError):
                    pass
        for thread in self._threads:
            thread.join(timeout=0.5)
        if self._timer is not None:
            if self._timer.ident is not None and self._timer is not threading.current_thread():
                self._timer.join(timeout=0.5)
            self._timer = None
        if self.proc is not None:
            for name in ("stdout", "stderr"):
                if any(t.name == "bounded-process-" + name and t.is_alive() for t in self._threads):
                    continue
                try:
                    getattr(self.proc, name).close()
                except (OSError, ValueError):
                    pass

    def __exit__(self, exc_type, exc, traceback):
        self.close()


@dataclass
class ExecutionResult:
    returncode: int
    stdout: bytes
    stderr: bytes
    elapsed: float


def run_bounded(command, *, cwd, timeout, stdout_limit, stderr_limit=1048576, output=None):
    """Like subprocess.run, with live output caps and descendant cleanup."""
    chunks = []
    with ProcessSession(
        command,
        cwd=cwd,
        timeout=timeout,
        stdout_limit=stdout_limit,
        stderr_limit=stderr_limit,
    ) as session:
        while (data := session.read()) is not None:
            if output is None:
                chunks.append(data)
            else:
                output.write(data)
        return ExecutionResult(session.proc.returncode, b"".join(chunks), session.stderr, session.elapsed)


class LineFramer:
    """CRLF-aware incremental framing, linear in input size and line-bounded."""

    def __init__(self, max_line):
        if type(max_line) is not int or max_line <= 0:
            raise ValueError("line limit must be a positive integer")
        self.max_line = max_line
        self.pending = bytearray()
        self._search_from = 0

    def feed(self, data):
        self.pending.extend(data)
        start = 0
        search_from = self._search_from
        try:
            while (end := self.pending.find(b"\n", search_from)) >= 0:
                content_end = end - 1 if end > start and self.pending[end - 1] == 13 else end
                if content_end - start > self.max_line:
                    raise ExecutionError("line-limit", f"process output line exceeded {self.max_line} bytes")
                line = bytes(self.pending[start:content_end])
                start = search_from = end + 1
                yield line
            search_from = len(self.pending)
            length = len(self.pending) - start
            if length > self.max_line and not (length == self.max_line + 1 and self.pending[-1] == 13):
                raise ExecutionError("line-limit", f"process output line exceeded {self.max_line} bytes")
        finally:
            if start:
                del self.pending[:start]
            self._search_from = search_from - start
