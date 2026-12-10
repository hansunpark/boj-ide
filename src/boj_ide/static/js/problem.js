"use strict";
const TEMPLATE = "import sys\ninput = sys.stdin.readline\n\n";

class ProblemTab {
  constructor(id) {
    this.id = id;
    this.key = `p${id}`;
    this.kind = "problem";
    this.closable = true;
    this.title = `${id}번`;
    this.level = null;
    this.problem = null;
    this.meta = null;
    this.busy = false;
    this.editor = null;
    this.hasStatus = false;
    this.panelTab = "samples";
    this.subs = new Map();
    this.embedKey = `prob:${id}`;
    this.statusKey = `status:${id}`;
    this.el = document.createElement("div");
    this.el.className = "page work";
    this.el.innerHTML = `
      <section class="pleft">
        <div class="p-head"><div class="p-title"><h1>${id}번</h1></div></div>
        ${DESKTOP ? `<div class="embed-host"><p class="muted">BOJ 문제 페이지를 불러오는 중…</p></div>`
                  : `<div class="problem"><p class="muted">${id}번 불러오는 중…</p></div>`}
      </section>
      <div class="split" title="드래그해서 크기 조절"></div>
      <section class="ide">
        <div class="toolbar">
          <button class="primary" data-act="judge" title="Ctrl+Enter">▶ 예제 전체 실행</button>
          <button data-act="custom" title="Ctrl+Shift+Enter">사용자 입력으로 실행</button>
          <div class="spacer"></div>
          <span class="submit-msg muted"></span>
          <button class="submit" data-act="submit" title="BOJ 제출 페이지를 창 안에 열고 코드를 채웁니다">제출</button>
        </div>
        <div class="editor"></div>
        <div class="hsplit"></div>
        <div class="panel">
          <div class="tabs">
            <button data-tab="samples" class="active">예제</button>
            <button data-tab="custom">사용자 입력</button>
            ${DESKTOP ? `<button data-tab="status">채점 현황</button>` : ""}
            <button data-tab="mine">내 제출 기록 <span class="sub-count"></span></button>
            <span class="summary"></span>
          </div>
          <div class="tab t-samples"></div>
          <div class="tab t-custom" hidden>
            <div class="custom">
              <label>입력<textarea class="custom-in" spellcheck="false"></textarea></label>
              <label>출력<pre class="out custom-out"></pre></label>
            </div>
          </div>
          <div class="tab t-status nopad" hidden>
            <div class="status-host"><div class="status-empty">
              <p class="muted">BOJ 채점 현황 페이지를 여기에 띄웁니다. 제출하면 자동으로 열려요.</p>
              <button data-act="open-status">BOJ 채점 현황 열기</button></div></div>
          </div>
          <div class="tab t-mine" hidden></div>
        </div>
      </section>`;
    this.q = (s) => this.el.querySelector(s);
    this.bindUI();
    if (DESKTOP) {
      Bus.on("problem", (ev) => { if (ev.key === this.embedKey) this.onProblemData(ev.data); });
      Bus.on("status-view", (ev) => { if (ev.problem_id === this.id) { this.hasStatus = true; this.q(".status-empty").hidden = true; Shell.layoutEmbeds(); } });
      const ro = new ResizeObserver(() => Shell.layoutEmbeds());
      ro.observe(this.q(".embed-host")); ro.observe(this.q(".status-host"));
      window.boj.embedProblem(this.embedKey, id);
      this.loadMeta();
    } else {
      Data.problem(id).then((p) => this.onProblemData(p)).catch((e) => this.onProblemData({ error: e.message }));
    }
    this.loadSubs();
  }

  /* ---------- 탭 표시 ---------- */
  tabLabel() {
    return `${this.level != null ? tierBadge(this.level) : '<span class="tier" style="--tc:#555">…</span>'}
      <span class="tl-text"><b>${this.id}</b> ${esc(this.problem && !this.problem.error ? this.problem.title : this.meta?.title || "")}</span>
      ${this.pendingCount() ? '<span class="dot-pending" title="채점 중"></span>' : ""}`;
  }
  pendingCount() { return [...this.subs.values()].filter((s) => s.verdict === "WAIT" || s.verdict === "JUDGING").length; }
  onShow() { this.editor?.layout(); }
  onClose() {
    this.editor?.dispose();
    if (DESKTOP) { window.boj.closeEmbed(this.embedKey); window.boj.closeEmbed(this.statusKey); }
  }
  // 이 탭이 보일 때 BOJ 뷰를 올릴 위치들
  embedRects() {
    if (!DESKTOP) return [];
    const r = (el) => { const b = el.getBoundingClientRect(); return { x: b.left, y: b.top, width: b.width, height: b.height }; };
    const list = [{ key: this.embedKey, rect: r(this.q(".embed-host")) }];
    if (this.hasStatus && this.panelTab === "status") list.push({ key: this.statusKey, rect: r(this.q(".status-host")) });
    return list;
  }

  /* ---------- 로딩 ---------- */
  async onProblemData(p) {
    if (!p || p.error) {
      const msg = `<p class="notice">${esc(p?.error || "불러오기 실패")}</p>`;
      if (DESKTOP) this.q(".p-head").insertAdjacentHTML("beforeend", msg); else this.q(".problem").innerHTML = msg;
      return;
    }
    this.problem = p;
    this.title = p.title;
    if (!DESKTOP) this.renderProblemHtml();
    this.renderHeader();
    this.renderSamplePlaceholders();
    Shell.renderTabs();
    if (!this.editor) await this.initEditor();
    this.touch();
  }

  async initEditor() {
    const monaco = await MonacoReady;
    if (this.editor) return;
    this.editor = monaco.editor.create(this.q(".editor"), {
      language: "python", theme: prefersDark() ? "vs-dark" : "vs", automaticLayout: true, fontSize: 14,
      minimap: { enabled: false }, tabSize: 4, insertSpaces: true, scrollBeyondLastLine: false,
      fontFamily: "Consolas, 'D2Coding', monospace",
      value: store.get(`code:${this.id}`, TEMPLATE),
    });
    this.editor.onDidChangeModelContent(() => store.set(`code:${this.id}`, this.editor.getValue()));
    this.editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter, () => this.judgeAll());
    this.editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyMod.Shift | monaco.KeyCode.Enter, () => this.runCustom());
  }

  async loadMeta() {
    this.meta = await Data.meta(this.id);
    if (this.meta && !this.meta.error) this.level = this.meta.level;
    this.renderHeader();
    Shell.renderTabs();
    this.touch();
  }

  touch() {
    if (!this.problem && !this.meta) return;
    postJSON("/api/history/problem", {
      problem_id: this.id, title: this.problem?.title || this.meta?.title, level: this.level,
      tags: this.meta && !this.meta.error ? this.meta.tags : null,
    }).catch(() => {});
  }

  /* ---------- 렌더 ---------- */
  renderHeader() {
    const h = this.q(".p-head");
    const m = this.meta && !this.meta.error ? this.meta : null;
    const p = this.problem && !this.problem.error ? this.problem : null;
    let gain = "";
    if (m) {
      if (m.solvedByMe) gain = `<span class="chip chip-ac">✓ 해결한 문제</span>`;
      else if (m.gain != null) gain = m.gain > 0
        ? `<span class="chip chip-gain" title="solved.ac 공식 기준 추정치 (상위 100문제 합 + 푼 문제 수 보너스)">해결 시 레이팅 +${m.gain}</span>`
        : `<span class="chip" title="상위 100문제보다 쉬워 난이도 합에는 반영되지 않습니다">해결 시 레이팅 변동 없음</span>`;
      else if (!m.handle) gain = `<span class="chip">로그인하면 레이팅 상승폭 표시</span>`;
    }
    const title = p?.title || m?.title || "";
    h.innerHTML = `
      <div class="p-title">${m ? tierBadge(m.level, true) : ""}
        <div class="p-tt"><h1>${this.id}. ${esc(title)}</h1>
          <div class="p-chips">${m ? `<span class="chip">${tierName(m.level)}</span>` : ""}${gain}
            ${p ? `<span class="chip" title="PyPy3 실제 제한">⏱ ${esc(p.time_text)}${p.extra_time === false ? "" : " → ×3+2초"} · 💾 ${esc(p.memory_text)} → ×2+128MB</span>` : ""}
            ${p?.special_judge ? `<span class="chip chip-warn">스페셜 저지</span>` : ""}</div>
          ${m && m.tags.length ? `<div class="p-tags" title="알고리즘 분류 (스포일러 주의)"><span class="spoiler">분류: ${m.tags.map(esc).join(", ")}</span></div>` : ""}
        </div>
        ${DESKTOP ? `<button class="mini" data-act="reload" title="BOJ 페이지 새로고침">↻</button>` : ""}
      </div>`;
  }

  renderProblemHtml() { // 브라우저 모드 전용
    const p = this.problem;
    const sec = (t, h) => (h ? `<h2>${t}</h2><div>${h}</div>` : "");
    const samples = p.samples.map((x, i) => `
      <div class="sample-pair">
        <div class="sample-box"><h3>예제 입력 ${i + 1}</h3><pre>${esc(x.input)}</pre></div>
        <div class="sample-box"><h3>예제 출력 ${i + 1}</h3><pre>${esc(x.output)}</pre></div>
      </div>`).join("");
    this.q(".problem").innerHTML = `
      ${sec("문제", p.description)}${sec("입력", p.input)}${sec("출력", p.output)}${sec("제한", p.limit)}
      ${samples}${sec("힌트", p.hint)}<p class="limits"><a href="${p.url}" target="_blank">BOJ에서 보기</a></p>`;
    if (window.MathJax?.typesetPromise) MathJax.typesetPromise([this.q(".problem")]).catch(() => {});
  }

  renderSamplePlaceholders() {
    this.q(".t-samples").innerHTML = this.problem.samples.length
      ? this.problem.samples.map((_, i) => this.resultCard(i + 1, null)).join("")
      : `<p class="muted">예제가 없는 문제입니다. 사용자 입력 탭을 쓰세요.</p>`;
  }

  diffHtml(out, exp) {
    const a = out.replace(/\n+$/, "").split("\n"), b = exp.replace(/\n+$/, "").split("\n");
    return a.map((l, i) => (i < b.length && l.trimEnd() === b[i].trimEnd()
      ? esc(l) : `<span class="diff">${esc(l) || " "}</span>`)).join("\n");
  }

  resultCard(idx, r) {
    if (!r) return `<div class="res" data-idx="${idx}"><div class="res-head"><span>예제 ${idx}</span>
      <button class="mini" data-run="${idx - 1}">▶ 실행</button><span class="stat">아직 실행 안 함</span></div></div>`;
    const v = r.verdict;
    const stat = v === "RUN" ? "" : `${r.time_ms} ms · ${(r.memory_kb / 1024).toFixed(1)} MB`;
    const open = v !== "AC" && v !== "RUN";
    let body = "";
    if (v === "CE") body = `<div class="res-body full"><pre class="out">${esc(r.stderr)}</pre></div>`;
    else if (v !== "RUN") body = `<div class="res-body" ${open ? "" : "hidden"}>
        <div><h4>입력</h4><pre class="out">${esc(this.problem.samples[idx - 1]?.input || "")}</pre></div>
        <div><h4>내 출력</h4><pre class="out">${v === "WA" ? this.diffHtml(r.stdout, r.expected) : esc(r.stdout)}</pre></div>
        <div><h4>기대 출력</h4><pre class="out">${esc(r.expected)}</pre></div>
        ${r.stderr ? `<div style="grid-column:1/-1"><h4>stderr</h4><pre class="out">${esc(r.stderr)}</pre></div>` : ""}
      </div>`;
    return `<div class="res" data-idx="${idx}"><div class="res-head" data-toggle>
      <span>예제 ${idx}</span><button class="mini" data-run="${idx - 1}">▶ 실행</button>
      ${verdictHtml(v, v === "AC" ? "맞았습니다" : undefined)}<span class="stat">${stat}</span></div>${body}</div>`;
  }
  setCard(idx, r) { const el = this.q(`.res[data-idx="${idx}"]`); if (el) el.outerHTML = this.resultCard(idx, r); }

  /* ---------- 실행 ---------- */
  setBusy(b) { this.busy = b; this.el.querySelectorAll("[data-act=judge],[data-act=custom],[data-run]").forEach((x) => (x.disabled = b)); }
  limits() { const p = this.problem; return { time_limit: p.time_limit, memory_limit: p.memory_limit, extra_time: p.extra_time ?? true }; }

  async judgeAll() {
    if (this.busy || !this.editor || !this.problem) return;
    this.showTab("samples"); this.setBusy(true);
    this.problem.samples.forEach((_, i) => this.setCard(i + 1, { verdict: "RUN" }));
    const sum = this.q(".summary"); sum.textContent = ""; sum.className = "summary";
    try {
      const { results } = await postJSON("/api/judge", {
        code: this.editor.getValue(), problem_id: this.id, samples: this.problem.samples, ...this.limits() });
      results.forEach((r) => this.setCard(r.index, r));
      const ac = results.filter((r) => r.verdict === "AC").length, n = this.problem.samples.length;
      sum.textContent = `예제 ${ac} / ${n} 통과`;
      sum.className = `summary v v-${ac === n ? "ac" : "wa"}`;
    } catch (e) { sum.textContent = `오류: ${e.message}`; }
    finally { this.setBusy(false); }
  }

  async runOne(i) {
    if (this.busy || !this.editor || !this.problem) return;
    this.showTab("samples"); this.setBusy(true);
    const s = this.problem.samples[i];
    this.q(".summary").textContent = "";
    this.setCard(i + 1, { verdict: "RUN" });
    try {
      const r = await postJSON("/api/run", { code: this.editor.getValue(), input: s.input, problem_id: this.id, ...this.limits() });
      const verdict = r.status !== "OK" ? r.status : compareOut(r.stdout, s.output);
      this.setCard(i + 1, { ...r, verdict, expected: s.output });
    } catch (e) { this.q(".summary").textContent = `오류: ${e.message}`; }
    finally { this.setBusy(false); }
  }

  async runCustom() {
    if (this.busy || !this.editor || !this.problem) return;
    this.showTab("custom"); this.setBusy(true);
    const out = this.q(".custom-out");
    out.textContent = "실행 중…";
    try {
      const r = await postJSON("/api/run", { code: this.editor.getValue(), input: this.q(".custom-in").value, problem_id: this.id, ...this.limits() });
      out.innerHTML = `${verdictHtml(r.status)} <span class="muted">${r.time_ms} ms · ${(r.memory_kb / 1024).toFixed(1)} MB</span>\n` +
        esc(r.stdout) + (r.stderr ? `\n<span class="v v-wa">${esc(r.stderr)}</span>` : "");
    } catch (e) { out.textContent = `오류: ${e.message}`; }
    finally { this.setBusy(false); }
  }

  /* ---------- 제출 ---------- */
  async submit() {
    const msg = this.q(".submit-msg"), btn = this.q("[data-act=submit]");
    if (!DESKTOP) { msg.textContent = "제출은 데스크톱 앱에서만 됩니다."; return; }
    if (!this.editor || btn.disabled) return;
    const code = this.editor.getValue();
    if (!code.trim()) { msg.textContent = "코드가 비어 있어요."; return; }
    btn.disabled = true; msg.textContent = "제출 페이지 여는 중…";
    const args = { problemId: this.id, code, title: this.problem?.title, level: this.level };
    try {
      let r = await window.boj.submit(args);
      if (r.error === "login") {
        msg.textContent = "백준 로그인이 필요합니다.";
        const a = await window.boj.login("boj");
        if (!a.boj) { msg.textContent = "로그인하지 않아 제출을 취소했어요."; return; }
        msg.textContent = "제출 페이지 여는 중…";
        r = await window.boj.submit(args);
      }
      if (r.error) { msg.textContent = r.error === "cancelled" ? "제출을 취소했어요." : `제출 실패: ${r.error}`; return; }
      msg.textContent = `제출됨 #${r.solutionId}`;
      this.subs.set(r.solutionId, { solution_id: r.solutionId, verdict: "WAIT", result_text: "기다리는 중", submitted_at: Date.now() / 1000, code });
      this.renderSubs();
      this.hasStatus = true; this.q(".status-empty").hidden = true;
      this.showTab("status");
      Shell.renderTabs();
    } catch (e) { msg.textContent = `제출 실패: ${e.message}`; }
    finally { btn.disabled = false; }
  }

  async loadSubs() {
    try {
      const { items } = await getJSON(`/api/history/submissions?problem_id=${this.id}`);
      for (const s of items) if (!this.subs.has(s.solution_id)) this.subs.set(s.solution_id, s);
      this.renderSubs();
      // 결과를 아직 못 받은 제출이 있으면 이 문제의 BOJ 채점 현황 페이지를 열어 결과를 받아온다
      if (DESKTOP && this.pendingCount() && !this.hasStatus) window.boj.openStatus(this.id);
    } catch {}
  }

  onJudge(ev) {
    const s = this.subs.get(ev.solution_id) || { solution_id: ev.solution_id };
    Object.assign(s, { verdict: ev.verdict, result_text: ev.result_text, time_ms: ev.time_ms, memory_kb: ev.memory_kb });
    this.subs.set(ev.solution_id, s);
    this.renderSubs();
    if (ev.final) {
      this.q(".submit-msg").innerHTML = `#${ev.solution_id} ${verdictHtml(ev.verdict, ev.result_text)}`;
      if (ev.verdict === "AC") setTimeout(() => this.loadMeta(), 4000); // solved.ac 반영 대기
    }
    Shell.renderTabs();
  }

  renderSubs() {
    const list = [...this.subs.values()].sort((a, b) => b.solution_id - a.solution_id);
    this.q(".sub-count").textContent = list.length ? `(${list.length})` : "";
    this.q(".t-mine").innerHTML = list.length ? `
      <table class="grid"><thead><tr><th>제출 번호</th><th>결과</th><th>메모리</th><th>시간</th><th>제출</th><th></th></tr></thead><tbody>
      ${list.map((s) => `<tr>
        <td>${s.solution_id}</td>
        <td>${verdictHtml(s.verdict, s.result_text)}${s.verdict === "WAIT" || s.verdict === "JUDGING" ? ' <span class="spin"></span>' : ""}</td>
        <td>${s.memory_kb != null ? s.memory_kb + " KB" : ""}</td><td>${s.time_ms != null ? s.time_ms + " ms" : ""}</td>
        <td class="muted">${fmtAgo(s.submitted_at)}</td>
        <td>${s.code ? `<button class="mini" data-load="${s.solution_id}" title="이 제출의 코드를 에디터로 불러오기">코드 불러오기</button>` : ""}</td></tr>`).join("")}
      </tbody></table>` : `<p class="muted">이 앱에서 제출한 기록이 없습니다.</p>`;
  }

  /* ---------- UI ---------- */
  showTab(name) {
    this.panelTab = name;
    this.el.querySelectorAll(".tabs button[data-tab]").forEach((b) => b.classList.toggle("active", b.dataset.tab === name));
    for (const t of ["samples", "custom", "status", "mine"]) { const el = this.q(`.t-${t}`); if (el) el.hidden = t !== name; }
    Shell.layoutEmbeds();
  }

  bindUI() {
    this.el.addEventListener("click", (e) => {
      const t = e.target;
      const act = t.closest("[data-act]")?.dataset.act;
      if (act === "judge") this.judgeAll();
      if (act === "custom") this.runCustom();
      if (act === "submit") this.submit();
      if (act === "reload") window.boj.reloadEmbed(this.embedKey);
      if (act === "open-status") window.boj.openStatus(this.id);
      const tab = t.closest("[data-tab]"); if (tab) this.showTab(tab.dataset.tab);
      const run = t.closest("[data-run]"); if (run) { e.stopPropagation(); this.runOne(+run.dataset.run); return; }
      const tg = t.closest("[data-toggle]"); if (tg) tg.nextElementSibling?.toggleAttribute("hidden");
      const ld = t.closest("[data-load]");
      if (ld) { const s = this.subs.get(+ld.dataset.load); if (s?.code && this.editor) this.editor.setValue(s.code); }
      const a = t.closest("a[href^='http']");
      if (a && DESKTOP) { e.preventDefault(); window.boj.openExternal(a.href); }
    });
    dragger(this.q(".split"), (ev) => {
      const left = this.el.getBoundingClientRect().left;
      this.q(".pleft").style.width = Math.min(Math.max(ev.clientX - left, 280), this.el.clientWidth - 360) + "px";
    });
    dragger(this.q(".hsplit"), (ev) => {
      const ide = this.q(".ide").getBoundingClientRect();
      this.q(".panel").style.height = Math.min(Math.max(ide.bottom - ev.clientY, 80), ide.height - 160) + "px";
    });
  }
}

function compareOut(out, exp) {
  const norm = (s) => { const l = s.split("\n").map((x) => x.trimEnd()); while (l.length && l.at(-1) === "") l.pop(); return l.join("\n"); };
  if (norm(out) === norm(exp)) return "AC";
  return out.split(/\s+/).join(" ").trim() === exp.split(/\s+/).join(" ").trim() ? "PE" : "WA";
}

function dragger(handle, onMove) {
  handle.addEventListener("mousedown", (e) => {
    e.preventDefault();
    const move = (ev) => onMove(ev);
    // 드래그 중에는 BOJ 뷰가 마우스를 가로채지 않도록 잠시 내린다
    const up = () => { removeEventListener("mousemove", move); removeEventListener("mouseup", up); document.body.style.userSelect = ""; Shell.dragging = false; Shell.layoutEmbeds(); };
    document.body.style.userSelect = "none";
    Shell.dragging = true; Shell.layoutEmbeds();
    addEventListener("mousemove", move); addEventListener("mouseup", up);
  });
}
