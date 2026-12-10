"use strict";
const $ = (s, root = document) => root.querySelector(s);
const $$ = (s, root = document) => [...root.querySelectorAll(s)];
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v === null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
};
const DESKTOP = !!(window.boj && window.boj.isDesktop);

/* ---------- 티어 ---------- */
const TIER_GROUPS = ["Bronze", "Silver", "Gold", "Platinum", "Diamond", "Ruby"];
const ROMAN = ["V", "IV", "III", "II", "I"];
const TIER_COLOR = { Unrated: "#7d8590", Bronze: "#ad5600", Silver: "#435f7a", Gold: "#ec9a00", Platinum: "#27e2a4", Diamond: "#00b4fc", Ruby: "#ff0062", Master: "#b491ff" };
// 사용자 티어 달성 레이팅 (solved.ac 도움말, 2026-12 기준)
const TIER_THRESHOLDS = [0, 30, 60, 90, 120, 150, 200, 300, 400, 500, 650, 800, 950, 1100, 1250, 1400,
  1600, 1750, 1900, 2000, 2100, 2200, 2300, 2400, 2500, 2600, 2700, 2800, 2850, 2900, 2950, 3000];

function tierGroup(level) {
  if (!level) return "Unrated";
  if (level >= 31) return "Master";
  return TIER_GROUPS[Math.floor((level - 1) / 5)];
}
function tierName(level) {
  if (!level) return "Unrated";
  if (level >= 31) return "Master";
  return `${tierGroup(level)} ${ROMAN[(level - 1) % 5]}`;
}
function tierShort(level) {
  if (!level) return "?";
  if (level >= 31) return "M";
  return `${tierGroup(level)[0]}${5 - ((level - 1) % 5)}`;
}
function tierBadge(level, big = false) {
  const g = tierGroup(level);
  return `<span class="tier${big ? " big" : ""}" style="--tc:${TIER_COLOR[g]}" title="${tierName(level)}">${tierShort(level)}</span>`;
}
const bonusBySolved = (n) => Math.round(250 * (1 - Math.pow(0.9975, n)));

/* ---------- 포맷 ---------- */
function fmtDuration(sec) {
  sec = Math.round(sec || 0);
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60);
  if (h) return `${h}시간 ${m}분`;
  if (m) return `${m}분`;
  return `${sec}초`;
}
function fmtAgo(ts) {
  if (!ts) return "";
  const d = Date.now() / 1000 - ts;
  if (d < 60) return "방금";
  if (d < 3600) return `${Math.floor(d / 60)}분 전`;
  if (d < 86400) return `${Math.floor(d / 3600)}시간 전`;
  return new Date(ts * 1000).toLocaleDateString("ko-KR");
}

/* ---------- 판정 ---------- */
const VERDICT = {
  AC: "맞았습니다!!", WA: "틀렸습니다", PE: "출력 형식이 잘못되었습니다", TLE: "시간 초과", MLE: "메모리 초과",
  OLE: "출력 초과", RE: "런타임 에러", CE: "컴파일 에러", OK: "실행 완료", RUN: "실행 중…", PAC: "맞았습니다 (부분 점수)",
  WAIT: "기다리는 중", JUDGING: "채점 중", FAIL: "채점 불가", DEL: "삭제된 제출", AWA: "!맞았습니다",
};
const verdictClass = (v) => ({ AC: "ac", PAC: "ac", AWA: "ac", WA: "wa", RE: "wa", CE: "wa", FAIL: "wa",
  TLE: "warn", MLE: "warn", OLE: "warn", PE: "warn", WAIT: "pend", JUDGING: "pend", RUN: "pend", OK: "ac" }[v] || "pend");
function verdictHtml(v, text) {
  return `<span class="v v-${verdictClass(v)}">${esc(text || VERDICT[v] || v)}</span>`;
}

/* ---------- 데이터 ---------- */
async function getJSON(url) {
  const r = await fetch(url);
  const j = await r.json();
  if (!r.ok) throw new Error(j.detail || r.statusText);
  return j;
}
async function postJSON(url, body) {
  const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const j = await r.json();
  if (!r.ok) throw new Error(j.detail || r.statusText);
  return j;
}
const Data = {
  async problem(id) { // 브라우저 모드 전용 (데스크톱은 BOJ 페이지를 직접 임베드)
    return getJSON(`/api/problem/${id}`);
  },
  async meta(id) {
    if (DESKTOP) return window.boj.meta(id).catch(() => null);
    return null;
  },
};

/* ---------- 이벤트 버스 ---------- */
const Bus = {
  h: {},
  on(t, f) { (this.h[t] ||= []).push(f); },
  emit(t, e) { (this.h[t] || []).forEach((f) => { try { f(e); } catch (err) { console.error(err); } }); },
};
if (DESKTOP) window.boj.onEvent((ev) => Bus.emit(ev.type, ev));

/* ---------- 툴팁 / 모달 ---------- */
const Tooltip = {
  show(html, x, y) {
    const t = $("#tooltip");
    t.innerHTML = html; t.hidden = false;
    const r = t.getBoundingClientRect();
    t.style.left = Math.min(x + 12, innerWidth - r.width - 8) + "px";
    t.style.top = Math.max(8, y - r.height - 10) + "px";
  },
  hide() { $("#tooltip").hidden = true; },
  bind(root) {
    root.addEventListener("mousemove", (e) => {
      const el = e.target.closest("[data-tip]");
      if (el && root.contains(el)) Tooltip.show(el.dataset.tip, e.clientX, e.clientY); else Tooltip.hide();
    });
    root.addEventListener("mouseleave", () => Tooltip.hide());
  },
};
function showModal(title, text) {
  $("#modal-title").textContent = title;
  $("#modal-body").textContent = text;
  $("#modal").hidden = false;
  if (typeof Shell !== "undefined") Shell.layoutEmbeds();
}

/* ---------- Monaco ---------- */
require.config({ paths: { vs: "https://cdnjs.cloudflare.com/ajax/libs/monaco-editor/0.52.0/min/vs" } });
const MonacoReady = new Promise((resolve) => require(["vs/editor/editor.main"], () => resolve(window.monaco)));
const prefersDark = () => matchMedia("(prefers-color-scheme: dark)").matches;
