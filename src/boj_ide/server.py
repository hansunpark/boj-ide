from __future__ import annotations

import asyncio
from pathlib import Path

from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from . import history, scraper
from .sandbox import as_dict, run_pypy

STATIC = Path(__file__).resolve().parent / "static"
app = FastAPI(title="BOJ IDE")
_run_lock = asyncio.Semaphore(2)  # 동시 실행 수 제한


class RunReq(BaseModel):
    code: str
    input: str = ""
    time_limit: float = 2.0
    memory_limit: int = 256
    extra_time: bool = True
    problem_id: int | None = None


class Sample(BaseModel):
    input: str
    output: str


class JudgeReq(BaseModel):
    code: str
    problem_id: int
    samples: list[Sample] | None = None  # 데스크톱 앱은 숨겨진 브라우저로 받은 예제를 같이 보냄
    time_limit: float | None = None
    memory_limit: int | None = None
    extra_time: bool = True


class SubmissionReq(BaseModel):
    solution_id: int
    problem_id: int
    title: str | None = None
    level: int | None = None
    language: str | None = None
    code: str | None = None
    submitted_at: int | None = None
    verdict: str | None = None
    result_text: str | None = None
    time_ms: int | None = None
    memory_kb: int | None = None


class ProblemTouch(BaseModel):
    problem_id: int
    title: str | None = None
    level: int | None = None
    tags: list[str] | None = None


class Activity(BaseModel):
    problem_id: int
    seconds: int = 0
    runs: int = 0


def compare(out: str, expected: str) -> str:
    """BOJ 방식에 가깝게: 줄 끝 공백/마지막 빈 줄은 무시."""
    def norm(s: str) -> list[str]:
        lines = [ln.rstrip() for ln in s.replace("\r\n", "\n").split("\n")]
        while lines and lines[-1] == "":
            lines.pop()
        return lines
    if norm(out) == norm(expected):
        return "AC"
    if out.split() == expected.split():
        return "PE"
    return "WA"


async def _run(code: str, stdin: str, tl: float, ml: int, extra: bool = True) -> dict:
    async with _run_lock:
        return as_dict(await asyncio.to_thread(run_pypy, code, stdin, tl, ml, extra))


@app.get("/api/health")
async def health():
    return {"ok": True}


@app.get("/api/problem/{pid}")
async def problem(pid: int, refresh: bool = False):
    try:
        return await asyncio.to_thread(scraper.fetch_problem, pid, refresh)
    except LookupError as e:
        raise HTTPException(404, str(e))
    except Exception as e:
        raise HTTPException(502, f"문제를 가져오지 못했습니다: {e}")


@app.post("/api/run")
async def run(req: RunReq):
    if req.problem_id:
        await asyncio.to_thread(history.add_activity, req.problem_id, 0, 1)
    return await _run(req.code, req.input, req.time_limit, req.memory_limit, req.extra_time)


@app.post("/api/judge")
async def judge(req: JudgeReq):
    if req.samples is not None:
        samples = [s.model_dump() for s in req.samples]
        tl, ml, extra = req.time_limit or 2.0, req.memory_limit or 256, req.extra_time
    else:
        p = await asyncio.to_thread(scraper.fetch_problem, req.problem_id)
        samples, tl, ml, extra = p["samples"], p["time_limit"], p["memory_limit"], p.get("extra_time", True)
    await asyncio.to_thread(history.add_activity, req.problem_id, 0, 1)
    results = []
    for i, s in enumerate(samples, 1):
        r = await _run(req.code, s["input"], tl, ml, extra)
        verdict = r["status"] if r["status"] != "OK" else compare(r["stdout"], s["output"])
        results.append({"index": i, "verdict": verdict, "expected": s["output"], **r})
        if r["status"] == "CE":
            break
    return {"results": results}


# ---------------------------------------------------------------- 공부 기록
@app.post("/api/history/submission")
async def h_submission(req: SubmissionReq):
    await asyncio.to_thread(history.upsert_submission, req.model_dump())
    return {"ok": True}


@app.get("/api/history/pending")
async def h_pending():
    return {"items": await asyncio.to_thread(history.pending)}


@app.post("/api/history/problem")
async def h_problem(req: ProblemTouch):
    await asyncio.to_thread(history.touch_problem, req.model_dump())
    return {"ok": True}


@app.post("/api/history/activity")
async def h_activity(req: Activity):
    await asyncio.to_thread(history.add_activity, req.problem_id, req.seconds, req.runs)
    return {"ok": True}


@app.get("/api/history/submissions")
async def h_submissions(problem_id: int | None = None, limit: int = 200):
    return {"items": await asyncio.to_thread(history.submissions, problem_id, limit)}


@app.get("/api/history/summary")
async def h_summary(days: int = 182):
    return await asyncio.to_thread(history.summary, days)


@app.get("/")
async def index():
    return FileResponse(STATIC / "index.html")


app.mount("/static", StaticFiles(directory=STATIC), name="static")
