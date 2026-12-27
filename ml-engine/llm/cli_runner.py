from __future__ import annotations

import asyncio
import os
import shutil
import signal
import subprocess
import sys
import tempfile
import threading
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Optional


@dataclass
class CLIRunResult:
    returncode: int
    stdout: str
    stderr: str


def _read_windows_registry_path_dirs() -> list[Path]:
    """Read live Windows User/System PATH from registry so newly installed CLIs work without app restart."""
    if sys.platform != "win32":
        return []
    dirs: list[Path] = []
    try:
        import winreg

        for root, subkey in (
            (winreg.HKEY_CURRENT_USER, r"Environment"),
            (
                winreg.HKEY_LOCAL_MACHINE,
                r"SYSTEM\CurrentControlSet\Control\Session Manager\Environment",
            ),
        ):
            try:
                with winreg.OpenKey(root, subkey) as key:
                    raw_val, _ = winreg.QueryValueEx(key, "Path")
                for part in str(raw_val).split(";"):
                    expanded = os.path.expandvars(part.strip().strip('"'))
                    if expanded:
                        dirs.append(Path(expanded))
            except OSError:
                continue
    except Exception:
        pass
    return dirs


def resolve_cli_binary(name: str, custom_path: str = "") -> Optional[str]:
    """Locate a local CLI binary across PATH, live Windows registry PATH, .cmd/.exe shims, and user bin dirs."""
    if custom_path and custom_path.strip():
        cp = Path(os.path.expandvars(custom_path.strip().strip('"')))
        if cp.exists() and cp.is_file():
            return str(cp)

    found = shutil.which(name)
    if found:
        return found

    if sys.platform == "win32":
        for ext in (".cmd", ".exe", ".bat"):
            alt = shutil.which(f"{name}{ext}")
            if alt:
                return alt
        user_profile = Path(os.environ.get("USERPROFILE", ""))
        appdata = Path(os.environ.get("APPDATA", ""))
        localappdata = Path(os.environ.get("LOCALAPPDATA", ""))
        extra_dirs = [
            localappdata / name / "bin",
            localappdata / "agy" / "bin",
            localappdata / "Programs" / "Antigravity IDE" / "bin",
            localappdata / "Programs" / "Antigravity" / "bin",
            appdata / "npm",
            user_profile / ".local" / "bin",
            user_profile / ".cargo" / "bin",
            localappdata / "Programs" / name,
            localappdata / "Microsoft" / "WinGet" / "Links",
            *_read_windows_registry_path_dirs(),
        ]
        seen: set[str] = set()
        for folder in extra_dirs:
            key = str(folder).lower()
            if key in seen:
                continue
            seen.add(key)
            for suffix in (".exe", ".cmd", ".bat", ""):
                cand = folder / f"{name}{suffix}"
                if cand.exists() and cand.is_file():
                    return str(cand)
    else:
        home = Path.home()
        for folder in (
            home / ".local" / "bin",
            home / ".npm-global" / "bin",
            Path("/opt/homebrew/bin"),
            Path("/usr/local/bin"),
        ):
            cand = folder / name
            if cand.exists() and cand.is_file():
                return str(cand)

    return None


def _kill_pid_tree(pid: int) -> None:
    try:
        if sys.platform == "win32":
            subprocess.run(
                ["cmd", "/c", "taskkill", "/F", "/T", "/PID", str(pid)],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
                timeout=5,
            )
        else:
            try:
                os.killpg(os.getpgid(pid), signal.SIGKILL)
            except Exception:
                os.kill(pid, signal.SIGKILL)
    except Exception:
        pass


async def run_cli_isolated(
    binary: str,
    args: list[str],
    stdin_text: Optional[str] = None,
    timeout_sec: float = 120.0,
    cancel_event: Optional[asyncio.Event] = None,
    scratch_dir: Optional[Path] = None,
) -> CLIRunResult:
    """
    Execute a local CLI agent inside an isolated empty scratch directory with UTF-8
    stdin transport, no Windows console flash, and clean process-tree kill on timeout/cancel.
    Uses subprocess.Popen via asyncio.to_thread so it works reliably under BOTH Windows
    SelectorEventLoop (uvicorn --reload) and ProactorEventLoop.
    """
    owns_scratch = scratch_dir is None
    work_dir = scratch_dir or Path(tempfile.mkdtemp(prefix="mb_cli_"))
    work_dir.mkdir(parents=True, exist_ok=True)

    env = os.environ.copy()
    env["PYTHONIOENCODING"] = "utf-8"
    env["PYTHONUTF8"] = "1"
    env["NO_COLOR"] = "1"
    env["TERM"] = "dumb"

    cmd_exec: list[str] | str
    if sys.platform == "win32" and binary.lower().endswith((".cmd", ".bat")):
        # Wrap full command line in outer quotes for `cmd.exe /d /s /c "..."` so paths
        # containing spaces (e.g. `Antigravity IDE\bin\agy.cmd`) + quoted args never break.
        cmd_exec = f'cmd.exe /d /s /c "{subprocess.list2cmdline([binary, *args])}"'
    else:
        cmd_exec = [binary, *args]

    if cancel_event is not None and cancel_event.is_set():
        if owns_scratch:
            shutil.rmtree(work_dir, ignore_errors=True)
        raise asyncio.CancelledError("CLI translation cancelled by user")

    creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0) if sys.platform == "win32" else 0
    stdin_bytes = stdin_text.encode("utf-8") if stdin_text is not None else None

    proc_lock = threading.Lock()
    proc_holder: dict[str, Any] = {"proc": None, "cancelled": False}

    def _abort_proc() -> None:
        with proc_lock:
            proc_holder["cancelled"] = True
            proc = proc_holder["proc"]
        if proc is not None and proc.poll() is None:
            _kill_pid_tree(proc.pid)

    def _spawn_and_communicate() -> CLIRunResult:
        with proc_lock:
            if proc_holder["cancelled"]:
                return CLIRunResult(returncode=-1, stdout="", stderr="Cancelled before spawn")
        popen_kwargs: dict[str, Any] = {
            "cwd": str(work_dir),
            "env": env,
            "stdin": subprocess.PIPE if stdin_bytes is not None else subprocess.DEVNULL,
            "stdout": subprocess.PIPE,
            "stderr": subprocess.PIPE,
            "creationflags": creationflags,
        }
        if sys.platform != "win32":
            popen_kwargs["start_new_session"] = True
        proc = subprocess.Popen(cmd_exec, **popen_kwargs)
        should_kill = False
        with proc_lock:
            if proc_holder["cancelled"]:
                should_kill = True
            else:
                proc_holder["proc"] = proc
        if should_kill:
            _kill_pid_tree(proc.pid)
            try:
                proc.wait(timeout=3)
            except Exception:
                pass
            return CLIRunResult(returncode=-1, stdout="", stderr="Cancelled during spawn")
        stdout_b, stderr_b = proc.communicate(input=stdin_bytes)
        return CLIRunResult(
            returncode=int(proc.returncode or 0),
            stdout=(stdout_b or b"").decode("utf-8", errors="replace"),
            stderr=(stderr_b or b"").decode("utf-8", errors="replace"),
        )

    comm_task: Optional[asyncio.Task[CLIRunResult]] = None
    try:
        comm_task = asyncio.create_task(asyncio.to_thread(_spawn_and_communicate))
        if cancel_event is not None:
            cancel_task = asyncio.create_task(cancel_event.wait())
            done, pending = await asyncio.wait(
                {comm_task, cancel_task},
                timeout=timeout_sec,
                return_when=asyncio.FIRST_COMPLETED,
            )
            if cancel_task in pending:
                cancel_task.cancel()
            if cancel_task in done and comm_task not in done:
                _abort_proc()
                raise asyncio.CancelledError("CLI translation cancelled by user")
            if not done:
                _abort_proc()
                raise TimeoutError(f"CLI command timed out after {int(timeout_sec)}s")
            return comm_task.result()
        else:
            done, _ = await asyncio.wait({comm_task}, timeout=timeout_sec)
            if not done:
                _abort_proc()
                raise TimeoutError(f"CLI command timed out after {int(timeout_sec)}s")
            return comm_task.result()
    finally:
        if comm_task is not None and not comm_task.done():
            _abort_proc()
            try:
                await asyncio.wait_for(comm_task, timeout=3.0)
            except BaseException:
                pass
        if owns_scratch:
            shutil.rmtree(work_dir, ignore_errors=True)
