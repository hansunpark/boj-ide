"""공부 기록 저장소 (SQLite, data/history.db)."""

from __future__ import annotations

import json
import sqlite3
import threading
import time
from datetime import date, datetime, timedelta

from .sandbox import PROJECT_ROOT

DB_PATH = PROJECT_ROOT / "data" / "history.db"
_lock = threading.Lock()

SCHEMA = """
CREATE TABLE IF NOT EXISTS submissions (
  solution_id  INTEGER PRIMARY KEY,
  problem_id   INTEGER NOT NULL,
  title        TEXT,
  level        INTEGER,
  language     TEXT,
  code         TEXT,
  submitted_at INTEGER,
  verdict      TEXT,
  result_text  TEXT,
  time_ms      INTEGER,
  memory_kb    INTEGER,
  updated_at   INTEGER
);
CREATE INDEX IF NOT EXISTS ix_sub_problem ON submissions(problem_id);
CREATE TABLE IF NOT EXISTS activity (
  day        TEXT NOT NULL,
  problem_id INTEGER NOT NULL,
  seconds    INTEGER NOT NULL DEFAULT 0,
  runs       INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, problem_id)
);
CREATE TABLE IF NOT EXISTS problems (
  problem_id   INTEGER PRIMARY KEY,
  title        TEXT,
  level        INTEGER,
  tags         TEXT,
  first_opened INTEGER,
  last_opened  INTEGER
);
"""


def _conn() -> sqlite3.Connection:
    DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    c = sqlite3.connect(DB_PATH)
    c.row_factory = sqlite3.Row
    c.executescript(SCHEMA)
    return c


def _today() -> str:
    return date.today().isoformat()


SUB_FIELDS = ("problem_id", "title", "level", "language", "code", "submitted_at",
              "verdict", "result_text", "time_ms", "memory_kb")


def upsert_submission(d: dict) -> None:
    sid = int(d["solution_id"])
    fields = {k: d[k] for k in SUB_FIELDS if d.get(k) is not None}
    with _lock, _conn() as c:
        if c.execute("SELECT 1 FROM submissions WHERE solution_id=?", (sid,)).fetchone():
            if fields:
                sets = ", ".join(f"{k}=?" for k in fields)
                c.execute(f"UPDATE submissions SET {sets}, updated_at=? WHERE solution_id=?",
                          (*fields.values(), int(time.time()), sid))
        else:
            cols = ["solution_id", *fields, "updated_at"]
            c.execute(f"INSERT INTO submissions ({', '.join(cols)}) VALUES ({', '.join('?' * len(cols))})",
                      (sid, *fields.values(), int(time.time())))


def pending() -> list[dict]:
    with _conn() as c:
        rows = c.execute("SELECT solution_id, problem_id, submitted_at FROM submissions "
                         "WHERE verdict IN ('WAIT','JUDGING')").fetchall()
    return [dict(r) for r in rows]


def touch_problem(d: dict) -> None:
    now = int(time.time())
    with _lock, _conn() as c:
        c.execute(
            "INSERT INTO problems (problem_id, title, level, tags, first_opened, last_opened) VALUES (?,?,?,?,?,?) "
            "ON CONFLICT(problem_id) DO UPDATE SET title=COALESCE(excluded.title,title), "
            "level=COALESCE(excluded.level,level), tags=COALESCE(excluded.tags,tags), last_opened=excluded.last_opened",
            (d["problem_id"], d.get("title"), d.get("level"),
             json.dumps(d["tags"], ensure_ascii=False) if d.get("tags") is not None else None, now, now))


def add_activity(problem_id: int, seconds: int = 0, runs: int = 0) -> None:
    seconds = max(0, min(int(seconds), 120))  # 하트비트 한 번에 최대 2분
    with _lock, _conn() as c:
        c.execute("INSERT INTO activity (day, problem_id, seconds, runs) VALUES (?,?,?,?) "
                  "ON CONFLICT(day, problem_id) DO UPDATE SET seconds=seconds+excluded.seconds, runs=runs+excluded.runs",
                  (_today(), problem_id, seconds, runs))


def submissions(problem_id: int | None = None, limit: int = 200) -> list[dict]:
    q = ("SELECT s.*, COALESCE(s.title, p.title) AS title, COALESCE(s.level, p.level) AS level "
         "FROM submissions s LEFT JOIN problems p USING(problem_id)")
    args: tuple = ()
    if problem_id:
        q += " WHERE s.problem_id=?"
        args = (problem_id,)
    q += " ORDER BY s.solution_id DESC LIMIT ?"
    with _conn() as c:
        return [dict(r) for r in c.execute(q, (*args, limit)).fetchall()]


def summary(days: int = 182) -> dict:
    start = (date.today() - timedelta(days=days - 1)).isoformat()
    with _conn() as c:
        daily: dict[str, dict] = {}
        for r in c.execute("SELECT day, SUM(seconds) s, SUM(runs) r FROM activity WHERE day>=? GROUP BY day", (start,)):
            daily[r["day"]] = {"seconds": r["s"], "runs": r["r"], "submissions": 0, "ac": 0}
        for r in c.execute("SELECT submitted_at, verdict FROM submissions WHERE submitted_at IS NOT NULL"):
            day = datetime.fromtimestamp(r["submitted_at"]).date().isoformat()
            if day < start:
                continue
            d = daily.setdefault(day, {"seconds": 0, "runs": 0, "submissions": 0, "ac": 0})
            d["submissions"] += 1
            d["ac"] += r["verdict"] == "AC"

        verdicts = {r["verdict"]: r["n"] for r in c.execute(
            "SELECT verdict, COUNT(*) n FROM submissions GROUP BY verdict")}

        probs = []
        for r in c.execute("""
            SELECT p.problem_id, p.title, p.level, p.tags, p.first_opened, p.last_opened,
                   COALESCE(a.seconds,0) seconds, COALESCE(a.runs,0) runs,
                   COALESCE(s.n,0) submissions, COALESCE(s.ac,0) ac, s.first_ac
            FROM problems p
            LEFT JOIN (SELECT problem_id, SUM(seconds) seconds, SUM(runs) runs FROM activity GROUP BY problem_id) a USING(problem_id)
            LEFT JOIN (SELECT problem_id, COUNT(*) n, SUM(verdict='AC') ac,
                              MIN(CASE WHEN verdict='AC' THEN submitted_at END) first_ac
                       FROM submissions GROUP BY problem_id) s USING(problem_id)
            ORDER BY p.last_opened DESC"""):
            d = dict(r)
            d["tags"] = json.loads(d["tags"]) if d["tags"] else []
            probs.append(d)

        tags: dict[str, dict] = {}
        for p in probs:
            for t in p["tags"]:
                e = tags.setdefault(t, {"tag": t, "problems": 0, "solved": 0, "seconds": 0})
                e["problems"] += 1
                e["solved"] += bool(p["ac"])
                e["seconds"] += p["seconds"]

    total_seconds = sum(p["seconds"] for p in probs)
    return {
        "daily": daily,
        "verdicts": verdicts,
        "problems": probs,
        "tags": sorted(tags.values(), key=lambda x: -x["seconds"]),
        "totals": {
            "seconds": total_seconds,
            "problems": len(probs),
            "solved": sum(1 for p in probs if p["ac"]),
            "submissions": sum(verdicts.values()),
            "ac": verdicts.get("AC", 0),
            "runs": sum(p["runs"] for p in probs),
        },
    }
