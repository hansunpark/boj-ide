"use strict";
class HistoryTab {
  constructor() {
    this.key = "history"; this.kind = "history"; this.closable = false; this.title = "공부 기록";
    this.el = document.createElement("div");
    this.el.className = "page scroll";
    this.el.innerHTML = `<div class="home-wrap hist"><p class="muted">불러오는 중…</p></div>`;
    this.q = (s) => this.el.querySelector(s);
    Tooltip.bind(this.el);
    this.el.addEventListener("click", (e) => {
      const o = e.target.closest("[data-open]"); if (o) { e.preventDefault(); Shell.openProblem(+o.dataset.open); }
      const c = e.target.closest("[data-code]");
      if (c) { const s = this.subs.find((x) => x.solution_id === +c.dataset.code); if (s) showModal(`#${s.solution_id} · ${s.problem_id}번 ${s.title || ""}`, s.code || ""); }
      const srt = e.target.closest("[data-sort]"); if (srt) { this.sort = srt.dataset.sort; this.renderProblems(); }
    });
    this.sort = "last_opened";
  }
  tabLabel() { return `<span class="ti">▤</span><span class="tl-text">공부 기록</span>`; }
  onShow() { this.load(); }

  async load() {
    try {
      [this.sum, this.subs] = await Promise.all([
        getJSON("/api/history/summary?days=182"),
        getJSON("/api/history/submissions?limit=100").then((r) => r.items),
      ]);
    } catch (e) { this.q(".hist").innerHTML = `<p class="notice">${esc(e.message)}</p>`; return; }
    this.render();
  }

  render() {
    const t = this.sum.totals;
    const today = new Date().toISOString().slice(0, 10);
    const todaySec = this.sum.daily[today]?.seconds || 0;
    this.q(".hist").innerHTML = `
      <div class="stats">
        <div class="card stat"><span>총 공부 시간</span><b>${fmtDuration(t.seconds)}</b><small>오늘 ${fmtDuration(todaySec)}</small></div>
        <div class="card stat"><span>본 문제</span><b>${t.problems}</b><small>해결 ${t.solved}</small></div>
        <div class="card stat"><span>제출</span><b>${t.submissions}</b><small>맞았습니다 ${t.ac}${t.submissions ? ` (${Math.round((t.ac / t.submissions) * 100)}%)` : ""}</small></div>
        <div class="card stat"><span>로컬 실행</span><b>${t.runs}</b><small>예제/사용자 입력 실행 횟수</small></div>
      </div>
      <section class="card"><h2>최근 26주 활동</h2><div class="heat-wrap">${this.heatmap()}</div>
        <div class="heat-legend muted">적음 ${[0, 1, 2, 3, 4].map((i) => `<i class="h${i}"></i>`).join("")} 많음 · 칸 = 하루 공부 시간 (문제 탭이 열려 있고 입력이 있을 때만 측정)</div></section>
      <div class="home-grid">
        <section class="card"><h2>제출 결과 분포</h2>${this.verdicts()}</section>
        <section class="card"><h2>알고리즘 분류별</h2>${this.tags()}</section>
      </div>
      <section class="card"><h2>문제별 기록</h2><div class="p-table"></div></section>
      <section class="card"><h2>제출 이력</h2>${this.subList()}</section>`;
    this.renderProblems();
  }

  heatmap() {
    const days = 26 * 7;
    const end = new Date(); end.setHours(0, 0, 0, 0);
    const start = new Date(end); start.setDate(end.getDate() - (days - 1) - end.getDay());
    const cols = [];
    let col = [];
    for (let d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) {
      const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
      const v = this.sum.daily[key] || { seconds: 0, runs: 0, submissions: 0, ac: 0 };
      const m = v.seconds / 60;
      const lvl = m === 0 && !v.submissions ? 0 : m < 15 ? 1 : m < 45 ? 2 : m < 90 ? 3 : 4;
      const tip = `<b>${key}</b><br>공부 ${fmtDuration(v.seconds)} · 실행 ${v.runs}회<br>제출 ${v.submissions} · 맞음 ${v.ac}`;
      col.push(`<i class="h${lvl}" data-tip="${tip}"></i>`);
      if (d.getDay() === 6) { cols.push(`<div class="hcol">${col.join("")}</div>`); col = []; }
    }
    if (col.length) cols.push(`<div class="hcol">${col.join("")}</div>`);
    return `<div class="heat">${cols.join("")}</div>`;
  }

  verdicts() {
    const v = this.sum.verdicts;
    const total = Object.values(v).reduce((a, b) => a + b, 0);
    if (!total) return `<p class="muted">아직 제출 기록이 없습니다.</p>`;
    const order = ["AC", "WA", "TLE", "MLE", "RE", "CE", "PE", "OLE", "PAC", "WAIT", "JUDGING"];
    const keys = [...order.filter((k) => v[k]), ...Object.keys(v).filter((k) => !order.includes(k))];
    return `<div class="vbars">${keys.map((k) => `
      <div class="vrow" data-tip="${esc(VERDICT[k] || k)}: ${v[k]}회 (${Math.round((v[k] / total) * 100)}%)">
        <span class="vlabel">${esc(VERDICT[k] || k)}</span>
        <span class="vtrack"><span class="vfill vf-${verdictClass(k)}" style="width:${(v[k] / total) * 100}%"></span></span>
        <span class="vnum">${v[k]}</span></div>`).join("")}</div>`;
  }

  tags() {
    const tags = this.sum.tags.slice(0, 12);
    if (!tags.length) return `<p class="muted">문제를 열면 solved.ac 분류가 기록됩니다.</p>`;
    return `<table class="grid"><thead><tr><th>분류</th><th>문제</th><th>해결</th><th>공부 시간</th></tr></thead><tbody>
      ${tags.map((t) => `<tr><td>${esc(t.tag)}</td><td>${t.problems}</td><td>${t.solved}</td><td>${fmtDuration(t.seconds)}</td></tr>`).join("")}
      </tbody></table>`;
  }

  renderProblems() {
    const ps = [...this.sum.problems];
    const k = this.sort;
    ps.sort((a, b) => (k === "level" ? (b.level || 0) - (a.level || 0) : (b[k] || 0) - (a[k] || 0)));
    const th = (key, label) => `<th><a href="#" data-sort="${key}" class="${k === key ? "sorted" : ""}">${label}</a></th>`;
    this.q(".p-table").innerHTML = ps.length ? `<table class="grid"><thead><tr><th>문제</th>${th("level", "난이도")}${th("seconds", "공부 시간")}${th("runs", "실행")}${th("submissions", "제출")}<th>상태</th>${th("last_opened", "최근")}</tr></thead><tbody>
      ${ps.map((p) => `<tr>
        <td><a href="#" data-open="${p.problem_id}">${p.problem_id} ${esc(p.title || "")}</a></td>
        <td>${p.level != null ? tierBadge(p.level) + " " + tierName(p.level) : ""}</td>
        <td>${fmtDuration(p.seconds)}</td><td>${p.runs}</td><td>${p.submissions}</td>
        <td>${p.ac ? verdictHtml("AC", "해결") : p.submissions ? verdictHtml("WA", "미해결") : '<span class="muted">시도 전</span>'}</td>
        <td class="muted">${fmtAgo(p.last_opened)}</td></tr>`).join("")}
      </tbody></table>` : `<p class="muted">아직 연 문제가 없습니다.</p>`;
  }

  subList() {
    if (!this.subs.length) return `<p class="muted">아직 이 앱에서 제출한 기록이 없습니다.</p>`;
    return `<table class="grid"><thead><tr><th>제출 번호</th><th>문제</th><th>결과</th><th>메모리</th><th>시간</th><th>제출</th><th></th></tr></thead><tbody>
      ${this.subs.map((s) => `<tr><td>${s.solution_id}</td>
        <td><a href="#" data-open="${s.problem_id}">${s.level != null ? tierBadge(s.level) : ""} ${s.problem_id} ${esc(s.title || "")}</a></td>
        <td>${verdictHtml(s.verdict, s.result_text)}</td>
        <td>${s.memory_kb != null ? s.memory_kb + " KB" : ""}</td><td>${s.time_ms != null ? s.time_ms + " ms" : ""}</td>
        <td class="muted">${fmtAgo(s.submitted_at)}</td>
        <td>${s.code ? `<button data-code="${s.solution_id}">코드 보기</button>` : ""}</td></tr>`).join("")}
      </tbody></table>`;
  }
}
