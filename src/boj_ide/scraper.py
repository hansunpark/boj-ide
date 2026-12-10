"""BOJ 문제 페이지 / solved.ac 정보 가져오기 (디스크 캐시)."""

from __future__ import annotations

import json
import re
from pathlib import Path
from urllib.parse import urljoin

import httpx
from bs4 import BeautifulSoup

from .sandbox import PROJECT_ROOT

CACHE = PROJECT_ROOT / "cache" / "problems"
UA = "boj-ide/0.2 (personal study tool)"  # 브라우저로 위장하지 않는다
TIERS = ["Unrated"] + [f"{t} {r}" for t in ("Bronze", "Silver", "Gold", "Platinum", "Diamond", "Ruby")
                       for r in ("V", "IV", "III", "II", "I")]


def _section_html(soup: BeautifulSoup, el_id: str, base: str) -> str:
    el = soup.find(id=el_id)
    if not el:
        return ""
    for s in el.find_all(["script", "style"]):
        s.decompose()
    for tag, attr in (("img", "src"), ("a", "href")):
        for t in el.find_all(tag):
            if t.get(attr):
                t[attr] = urljoin(base, t[attr])
        if tag == "a":
            for t in el.find_all("a"):
                t["target"] = "_blank"
    return el.decode_contents().strip()


def _parse_limit(text: str) -> float | None:
    m = re.search(r"([\d.]+)\s*초", text)
    return float(m.group(1)) if m else None


def _parse_mem(text: str) -> int | None:
    m = re.search(r"(\d+)\s*MB", text)
    return int(m.group(1)) if m else None


def fetch_problem(pid: int, refresh: bool = False) -> dict:
    CACHE.mkdir(parents=True, exist_ok=True)
    cached = CACHE / f"{pid}.json"
    if cached.exists() and not refresh:
        data = json.loads(cached.read_text(encoding="utf-8"))
        if data.get("solved"):  # solved.ac 정보가 없으면 다시 시도
            return data

    url = f"https://acmicpc.net/problem/{pid}"
    with httpx.Client(headers={"User-Agent": UA, "Accept-Language": "ko"}, timeout=15,
                      follow_redirects=True) as c:
        r = c.get(url)
        if r.status_code == 404:
            raise LookupError(f"{pid}번 문제를 찾을 수 없습니다.")
        r.raise_for_status()
        soup = BeautifulSoup(r.text, "html.parser")

        info = soup.select("#problem-info tbody td")
        time_text = info[0].get_text(" ", strip=True) if info else ""
        mem_text = info[1].get_text(" ", strip=True) if len(info) > 1 else ""

        samples = []
        i = 1
        while (inp := soup.find(id=f"sample-input-{i}")) is not None:
            out = soup.find(id=f"sample-output-{i}")
            samples.append({
                "input": inp.get_text().replace("\r\n", "\n"),
                "output": out.get_text().replace("\r\n", "\n") if out else "",
            })
            i += 1

        title_el = soup.find(id="problem_title")
        data = {
            "id": pid,
            "url": url,
            "title": title_el.get_text(strip=True) if title_el else f"{pid}번",
            "time_text": time_text,
            "memory_text": mem_text,
            "time_limit": _parse_limit(time_text) or 2.0,
            "memory_limit": _parse_mem(mem_text) or 256,
            "extra_time": "추가 시간 없음" not in time_text,
            "description": _section_html(soup, "problem_description", url),
            "input": _section_html(soup, "problem_input", url),
            "output": _section_html(soup, "problem_output", url),
            "limit": _section_html(soup, "problem_limit", url),
            "hint": _section_html(soup, "problem_hint", url),
            "samples": samples,
            "special_judge": bool(soup.find(string=re.compile("스페셜 저지"))),
        }

        try:  # solved.ac (실패해도 무시)
            sr = c.get("https://solved.ac/api/v3/problem/show", params={"problemId": pid},
                       headers={"x-solvedac-language": "ko", "Accept": "application/json"})
            s = sr.json() if sr.status_code == 200 else {}
            if "problemId" not in s:
                raise ValueError("solved.ac unavailable")
            data["solved"] = {
                "level": s.get("level", 0),
                "tier": TIERS[s.get("level", 0)],
                "tags": [next((d["name"] for d in t.get("displayNames", []) if d["language"] == "ko"),
                              t["key"]) for t in s.get("tags", [])],
                "accepted_users": s.get("acceptedUserCount"),
            }
        except Exception:
            data["solved"] = None

    cached.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
    return data
