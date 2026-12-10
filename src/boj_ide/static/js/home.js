"use strict";
class HomeTab {
  constructor() {
    this.key = "home"; this.kind = "home"; this.closable = false; this.title = "홈";
    this.auth = { boj: null, solved: null };
    this.user = null;
    this.el = document.createElement("div");
    this.el.className = "page scroll home";
    this.el.innerHTML = `<div class="home-wrap">
      <section class="card c-rating"></section>
      <div class="home-grid">
        <section class="card c-hist"></section>
        <section class="card c-gain"></section>
      </div>
      <section class="card c-recent"></section>
    </div>`;
    this.q = (s) => this.el.querySelector(s);
    Tooltip.bind(this.el);
    this.el.addEventListener("click", (e) => {
      const o = e.target.closest("[data-open]"); if (o) Shell.openProblem(+o.dataset.open);
    });
    Bus.on("auth", (a) => { this.auth = a; this.refresh(); });
    Bus.on("solved", () => setTimeout(() => this.refresh(true), 3000));
    Bus.on("judge", () => this.loadRecent());
    this.refresh();
  }
  tabLabel() { return `<span class="ti">⌂</span><span class="tl-text">홈 · 레이팅</span>`; }
  onShow() { if (Date.now() - (this.loadedAt || 0) > 60000) this.refresh(); }

  async refresh(force = false) {
    this.loadedAt = Date.now();
    this.loadRecent();
    if (!DESKTOP) {
      this.q(".c-rating").innerHTML = `<h2>레이팅</h2><p class="muted">로그인·제출·레이팅은 데스크톱 앱(<code>desktop/</code>)에서 사용할 수 있습니다. 지금은 브라우저 모드라 문제 보기·로컬 실행만 됩니다.</p>`;
      this.q(".c-hist").hidden = this.q(".c-gain").hidden = true;
      return;
    }
    this.q(".c-rating").innerHTML = `<h2>레이팅</h2><p class="muted">불러오는 중…</p>`;
    try { this.user = await window.boj.user(force); } catch { this.user = null; }
    this.renderRating();
  }

  renderRating() {
    const u = this.user;
    if (!u) {
      this.q(".c-rating").innerHTML = `<h2>레이팅</h2>
        <p class="muted">백준에 로그인하면 solved.ac 레이팅과 문제별 레이팅 상승폭을 보여드려요.</p>
        <button class="primary" onclick="Shell.login('boj')">백준 로그인</button>`;
      this.q(".c-hist").hidden = this.q(".c-gain").hidden = true;
      return;
    }
    this.q(".c-hist").hidden = this.q(".c-gain").hidden = false;
    const next = TIER_THRESHOLDS.findIndex((t) => t > u.rating);
    const cur = TIER_THRESHOLDS[Math.max(0, u.tier)] ?? 0;
    const nextT = next > 0 ? TIER_THRESHOLDS[next] : null;
    const pct = nextT ? Math.min(100, ((u.rating - cur) / (nextT - cur)) * 100) : 100;
    const hist = u.histogram || [];
    const count = hist.reduce((a, b) => a + b, 0);
    const minLv = count >= 100 ? hist.findIndex((c) => c > 0) : 0;
    this.q(".c-rating").innerHTML = `
      <div class="rating-top">
        ${tierBadge(u.tier, true)}
        <div>
          <div class="r-name" style="color:${TIER_COLOR[tierGroup(u.tier)]}">${tierName(u.tier)}</div>
          <div class="r-handle">${esc(u.handle)} · CLASS ${u.class}${u.classPlus ? "+" : ""} · ${u.solvedCount.toLocaleString()}문제 해결
            ${u.currentStreak ? ` · 🔥 ${u.currentStreak}일 연속` : ""}</div>
        </div>
        <div class="r-num"><span>${u.rating.toLocaleString()}</span><small>AC 레이팅</small></div>
      </div>
      <div class="progress" data-tip="${nextT ? `${tierName(next)}까지 ${nextT - u.rating}점` : "최고 티어"}">
        <div class="bar" style="width:${pct}%;background:${TIER_COLOR[tierGroup(u.tier)]}"></div></div>
      <div class="r-sub muted">${nextT ? `다음 티어 <b>${tierName(next)}</b>까지 <b>${nextT - u.rating}</b>점` : "최고 티어입니다"}</div>
      <div class="breakdown">
        <div><b>${u.ratingByProblemsSum}</b><span>상위 100문제 난이도 합</span></div>
        <div><b>+${u.ratingByClass}</b><span>클래스 보너스</span></div>
        <div><b>+${u.ratingBySolvedCount}</b><span>푼 문제 수 보너스</span></div>
      </div>`;
    this.renderHistogram(hist, count, minLv);
    this.renderGain(u, count, minLv);
  }

  renderHistogram(hist, count, minLv) {
    const max = Math.max(1, ...hist.slice(1));
    const bars = [];
    for (let lv = 1; lv <= 30; lv++) {
      const c = hist[lv] || 0;
      const h = c ? Math.max(4, (c / max) * 100) : 0;
      bars.push(`<div class="hb" data-tip="<b>${tierName(lv)}</b><br>${c}문제 · 레이팅 기여 ${c * lv}">
        <div class="hb-bar" style="height:${h}%;background:${TIER_COLOR[tierGroup(lv)]}"></div></div>`);
    }
    const axis = TIER_GROUPS.map((g) => `<span style="grid-column:span 5">${g}</span>`).join("");
    this.q(".c-hist").innerHTML = `
      <h2>레이팅에 반영된 상위 ${count}문제</h2>
      <p class="muted">${count >= 100 ? `가장 쉬운 반영 문제: <b>${tierName(minLv)}</b> — 이보다 어려운 문제를 풀어야 난이도 합이 오릅니다.` : `아직 ${100 - count}문제가 더 반영될 수 있어요. 지금은 어떤 문제를 풀어도 난이도만큼 오릅니다.`}</p>
      <div class="histo">${bars.join("")}</div><div class="histo-axis">${axis}</div>`;
  }

  renderGain(u, count, minLv) {
    const n = u.solvedCount || 0, b = bonusBySolved(n + 1) - bonusBySolved(n);
    const rows = TIER_GROUPS.map((g, gi) => {
      const cells = [];
      for (let k = 0; k < 5; k++) {
        const lv = gi * 5 + k + 1;
        const gain = (count >= 100 ? Math.max(0, lv - minLv) : lv) + b;
        cells.push(`<td data-tip="${tierName(lv)} 해결 시 +${gain}" class="${gain > b ? "" : "muted"}">+${gain}</td>`);
      }
      return `<tr><th style="color:${TIER_COLOR[g]}">${g}</th>${cells.join("")}</tr>`;
    }).join("");
    this.q(".c-gain").innerHTML = `
      <h2>새 문제 해결 시 레이팅 상승폭</h2>
      <p class="muted">아직 안 푼 문제 기준 · 푼 문제 수 보너스 +${b} 포함</p>
      <table class="grid gain"><thead><tr><th></th>${ROMAN.map((r) => `<th>${r}</th>`).join("")}</tr></thead><tbody>${rows}</tbody></table>`;
  }

  async loadRecent() {
    let items = [];
    try { items = (await getJSON("/api/history/submissions?limit=12")).items; } catch {}
    this.q(".c-recent").innerHTML = `<h2>최근 제출</h2>` + (items.length ? `
      <table class="grid"><thead><tr><th>문제</th><th>결과</th><th>메모리</th><th>시간</th><th>제출</th></tr></thead><tbody>
      ${items.map((s) => `<tr>
        <td><a href="#" data-open="${s.problem_id}">${s.level != null ? tierBadge(s.level) : ""} ${s.problem_id} ${esc(s.title || "")}</a></td>
        <td>${verdictHtml(s.verdict, s.result_text)}</td>
        <td>${s.memory_kb != null ? s.memory_kb + " KB" : ""}</td><td>${s.time_ms != null ? s.time_ms + " ms" : ""}</td>
        <td class="muted">${fmtAgo(s.submitted_at)}</td></tr>`).join("")}
      </tbody></table>` : `<p class="muted">아직 이 앱에서 제출한 기록이 없어요. 왼쪽 위에 문제 번호를 입력해 시작하세요.</p>`);
  }
}
