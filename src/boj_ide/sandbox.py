"""격리 실행기 (Windows Job Object 기반).

각 실행마다
  - 새 임시 디렉터리에 Main.py 를 쓰고 그 안에서만 실행
  - 최소 환경변수만 전달 (사용자 PATH/토큰류 미전달)
  - Job Object 로 메모리 상한, 자식 프로세스 생성 금지, 종료 시 강제 kill
  - 벽시계 타임아웃 + CPU 시간/최대 메모리 측정
을 적용한다. (네트워크/파일시스템 완전 차단은 아님 → 추후 Docker/WSL 러너로 교체 가능하도록
`run()` 인터페이스만 맞추면 된다.)
"""

from __future__ import annotations

import ctypes
import os
import shutil
import subprocess
import sys
import tempfile
import time
from ctypes import wintypes
from dataclasses import dataclass, asdict
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parents[2]
RUNTIMES = PROJECT_ROOT / "runtimes"
OUTPUT_LIMIT = 16 * 1024 * 1024  # 16MB, BOJ 출력 초과 근사


def find_pypy() -> Path:
    for p in sorted(RUNTIMES.glob("pypy-3.10*/pypy3.exe")):
        return p
    raise FileNotFoundError(
        "PyPy 런타임이 없습니다. `uv python install pypy-3.10 --install-dir runtimes` 를 실행하세요."
    )


# ---------------------------------------------------------------- Win32 Job Object
kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
ntdll = ctypes.WinDLL("ntdll")

JOB_OBJECT_LIMIT_ACTIVE_PROCESS = 0x00000008
JOB_OBJECT_LIMIT_PROCESS_MEMORY = 0x00000100
JOB_OBJECT_LIMIT_DIE_ON_UNHANDLED_EXCEPTION = 0x00000400
JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x00002000
JobObjectBasicAccountingInformation = 1
JobObjectExtendedLimitInformation = 9
CREATE_SUSPENDED = 0x00000004
CREATE_NO_WINDOW = 0x08000000


class IO_COUNTERS(ctypes.Structure):
    _fields_ = [(n, ctypes.c_ulonglong) for n in (
        "ReadOperationCount", "WriteOperationCount", "OtherOperationCount",
        "ReadTransferCount", "WriteTransferCount", "OtherTransferCount")]


class JOBOBJECT_BASIC_LIMIT_INFORMATION(ctypes.Structure):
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


class JOBOBJECT_EXTENDED_LIMIT_INFORMATION(ctypes.Structure):
    _fields_ = [
        ("BasicLimitInformation", JOBOBJECT_BASIC_LIMIT_INFORMATION),
        ("IoInfo", IO_COUNTERS),
        ("ProcessMemoryLimit", ctypes.c_size_t),
        ("JobMemoryLimit", ctypes.c_size_t),
        ("PeakProcessMemoryUsed", ctypes.c_size_t),
        ("PeakJobMemoryUsed", ctypes.c_size_t),
    ]


class JOBOBJECT_BASIC_ACCOUNTING_INFORMATION(ctypes.Structure):
    _fields_ = [
        ("TotalUserTime", ctypes.c_longlong),
        ("TotalKernelTime", ctypes.c_longlong),
        ("ThisPeriodTotalUserTime", ctypes.c_longlong),
        ("ThisPeriodTotalKernelTime", ctypes.c_longlong),
        ("TotalPageFaultCount", wintypes.DWORD),
        ("TotalProcesses", wintypes.DWORD),
        ("ActiveProcesses", wintypes.DWORD),
        ("TotalTerminatedProcesses", wintypes.DWORD),
    ]


kernel32.CreateJobObjectW.restype = wintypes.HANDLE
kernel32.CreateJobObjectW.argtypes = [wintypes.LPVOID, wintypes.LPCWSTR]
kernel32.SetInformationJobObject.argtypes = [wintypes.HANDLE, ctypes.c_int, wintypes.LPVOID, wintypes.DWORD]
kernel32.QueryInformationJobObject.argtypes = [wintypes.HANDLE, ctypes.c_int, wintypes.LPVOID, wintypes.DWORD, wintypes.LPVOID]
kernel32.AssignProcessToJobObject.argtypes = [wintypes.HANDLE, wintypes.HANDLE]
kernel32.CloseHandle.argtypes = [wintypes.HANDLE]
ntdll.NtResumeProcess.argtypes = [wintypes.HANDLE]


class Job:
    def __init__(self, memory_limit: int):
        self.h = kernel32.CreateJobObjectW(None, None)
        if not self.h:
            raise ctypes.WinError(ctypes.get_last_error())
        info = JOBOBJECT_EXTENDED_LIMIT_INFORMATION()
        info.BasicLimitInformation.LimitFlags = (
            JOB_OBJECT_LIMIT_ACTIVE_PROCESS
            | JOB_OBJECT_LIMIT_PROCESS_MEMORY
            | JOB_OBJECT_LIMIT_DIE_ON_UNHANDLED_EXCEPTION
            | JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
        )
        info.BasicLimitInformation.ActiveProcessLimit = 1
        info.ProcessMemoryLimit = memory_limit
        if not kernel32.SetInformationJobObject(
            self.h, JobObjectExtendedLimitInformation, ctypes.byref(info), ctypes.sizeof(info)
        ):
            raise ctypes.WinError(ctypes.get_last_error())

    def assign(self, proc_handle: int) -> None:
        if not kernel32.AssignProcessToJobObject(self.h, proc_handle):
            raise ctypes.WinError(ctypes.get_last_error())

    def stats(self) -> tuple[float, int]:
        acc = JOBOBJECT_BASIC_ACCOUNTING_INFORMATION()
        kernel32.QueryInformationJobObject(
            self.h, JobObjectBasicAccountingInformation, ctypes.byref(acc), ctypes.sizeof(acc), None)
        ext = JOBOBJECT_EXTENDED_LIMIT_INFORMATION()
        kernel32.QueryInformationJobObject(
            self.h, JobObjectExtendedLimitInformation, ctypes.byref(ext), ctypes.sizeof(ext), None)
        cpu = (acc.TotalUserTime + acc.TotalKernelTime) / 1e7
        return cpu, ext.PeakProcessMemoryUsed

    def close(self) -> None:
        if self.h:
            kernel32.CloseHandle(self.h)  # KILL_ON_JOB_CLOSE → 남은 프로세스 정리
            self.h = None


# ---------------------------------------------------------------- 실행
@dataclass
class RunResult:
    status: str  # OK | CE | RE | TLE | MLE | OLE
    stdout: str
    stderr: str
    time_ms: int
    memory_kb: int
    exit_code: int | None


def _minimal_env(tmp: str) -> dict[str, str]:
    keep = ("SYSTEMROOT", "WINDIR", "NUMBER_OF_PROCESSORS", "PROCESSOR_ARCHITECTURE")
    env = {k: os.environ[k] for k in keep if k in os.environ}
    env.update(TEMP=tmp, TMP=tmp, PYTHONIOENCODING="utf-8", PYTHONUTF8="1", PYTHONDONTWRITEBYTECODE="1")
    return env


def _read_capped(path: Path) -> tuple[str, bool]:
    size = path.stat().st_size
    with open(path, "rb") as f:
        data = f.read(OUTPUT_LIMIT)
    return data.decode("utf-8", errors="replace"), size > OUTPUT_LIMIT


def run_pypy(code: str, stdin: str, time_limit_s: float = 2.0, memory_limit_mb: int = 256,
             extra_time: bool = True) -> RunResult:
    """BOJ PyPy3 규칙: 시간 ×3+2초('추가 시간 없음' 문제는 그대로), 메모리 ×2+128MB."""
    pypy = find_pypy()
    real_time = time_limit_s * 3 + 2 if extra_time else time_limit_s
    real_mem = (memory_limit_mb * 2 + 128) * 1024 * 1024

    tmp = tempfile.mkdtemp(prefix="bojide-")
    try:
        main = Path(tmp) / "Main.py"
        main.write_text(code, encoding="utf-8", newline="\n")
        env = _minimal_env(tmp)

        # 1) 컴파일 (BOJ: pypy3 -W ignore -c "import py_compile; py_compile.compile(r'Main.py')")
        comp = subprocess.run(
            [str(pypy), "-W", "ignore", "-c",
             "import py_compile,sys\n"
             "try:\n py_compile.compile(r'Main.py', doraise=True)\n"
             "except py_compile.PyCompileError as e:\n print(e.msg, file=sys.stderr); sys.exit(1)"],
            cwd=tmp, env=env, capture_output=True, timeout=30, creationflags=CREATE_NO_WINDOW,
        )
        if comp.returncode != 0:
            err = comp.stderr.decode("utf-8", "replace").replace("\r\n", "\n")
            return RunResult("CE", "", err, 0, 0, comp.returncode)

        # 2) 실행 (BOJ: pypy3 -W ignore Main.py)
        in_path, out_path, err_path = (Path(tmp) / n for n in ("in.txt", "out.txt", "err.txt"))
        in_path.write_text(stdin, encoding="utf-8", newline="\n")
        job = Job(real_mem)
        try:
            with open(in_path, "rb") as fin, open(out_path, "wb") as fout, open(err_path, "wb") as ferr:
                proc = subprocess.Popen(
                    [str(pypy), "-W", "ignore", "Main.py"],
                    cwd=tmp, env=env, stdin=fin, stdout=fout, stderr=ferr,
                    creationflags=CREATE_SUSPENDED | CREATE_NO_WINDOW,
                )
                try:
                    job.assign(int(proc._handle))  # 실행 전에 Job 에 넣는다
                except OSError:
                    proc.kill()
                    raise
                ntdll.NtResumeProcess(int(proc._handle))
                t0 = time.perf_counter()
                timed_out = False
                try:
                    proc.wait(timeout=real_time)
                except subprocess.TimeoutExpired:
                    timed_out = True
                    proc.kill()
                    proc.wait()
                wall = time.perf_counter() - t0
            cpu, peak = job.stats()
        finally:
            job.close()

        stdout, ole = _read_capped(out_path)
        stderr, _ = _read_capped(err_path)
        # Windows 텍스트 모드 CRLF → LF (리눅스 채점 환경과 동일하게)
        stdout = stdout.replace("\r\n", "\n")
        stderr = stderr.replace("\r\n", "\n").replace(str(main), "Main.py")[-8000:]
        used = max(cpu, 0.0)
        rc = proc.returncode

        if timed_out or used > real_time:
            status = "TLE"
        elif ole:
            status = "OLE"
        elif peak >= real_mem * 0.98 or "MemoryError" in stderr:
            status = "MLE"
        elif rc != 0:
            status = "RE"
        else:
            status = "OK"
        return RunResult(status, stdout, stderr, int(min(used if not timed_out else wall, wall) * 1000),
                         peak // 1024, rc)
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def as_dict(r: RunResult) -> dict:
    return asdict(r)


if __name__ == "__main__":  # 빠른 수동 테스트
    print(run_pypy("a,b=map(int,input().split())\nprint(a+b)", "1 2\n"))
    print(run_pypy("while True: pass", "", time_limit_s=0.5))
    print(run_pypy("x=[0]*(10**9)", "", memory_limit_mb=64))
    print(run_pypy("import os\nos.system('echo hi')\nprint(1)", ""))
    print(run_pypy("print(1/0)", ""))
    print(run_pypy("print(", ""))
    sys.exit(0)
