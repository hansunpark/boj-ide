"use strict";
// 세로 탭 셸: 홈 / 공부 기록 / 문제 탭들
const Shell = {
  tabs: [],
  active: null,
  auth: { boj: null, solved: null },

  init() {
    this.home = new HomeTab();
    this.history = new HistoryTab();
    this.add(this.home); this.add(this.history);
    for (const t of store.get("openTabs", [])) {
      if (typeof t === "number") this.add(new ProblemTab(t), false);
      else if (t && t.web && DESKTOP) this.add(new WebTab(t.web, this.nextWebSeq()), false);
    }
    this.activate(store.get("activeTab", "home"));
    $("#sb-sites").addEventListener("click", (e) => {
      const b = e.target.closest("[data-site]"); if (b) this.openWeb(WEB_HOME[b.dataset.site]);
    });
    if (!DESKTOP) $("#sb-sites").hidden = true;
    Bus.on("open-web", (ev) => this.openWeb(ev.url));

    $("#open-form").addEventListener("submit", (e) => {
      e.preventDefault();
      const v = +$("#open-id").value;
      if (v) { this.openProblem(v); $("#open-id").value = ""; }
    });
    $("#tablist").addEventListener("click", (e) => {
      const x = e.target.closest("[data-close]");
      if (x) { e.stopPropagation(); this.close(x.dataset.close); return; }
      const t = e.target.closest("[data-key]");
      if (t) this.activate(t.dataset.key);
    });
    $("#tablist").addEventListener("auxclick", (e) => {
      const t = e.target.closest("[data-key]");
      if (e.button === 1 && t) { const tab = this.get(t.dataset.key); if (tab?.closable) this.close(tab.key); }
    });
    $("#account").addEventListener("click", (e) => {
      const b = e.target.closest("[data-login]"); if (b) this.login(b.dataset.login);
      if (e.target.closest("[data-logout]")) this.logout();
    });
    document.addEventListener("keydown", (e) => {
      if (e.ctrlKey && e.key.toLowerCase() === "w") { const t = this.get(this.active); if (t?.closable) { e.preventDefault(); this.close(t.key); } }
      if (e.ctrlKey && e.key === "Tab") { e.preventDefault(); this.cycle(e.shiftKey ? -1 : 1); }
      this.get(this.active)?.onKey?.(e);
    });
    $("#modal-close").addEventListener("click", () => { $("#modal").hidden = true; this.layoutEmbeds(); });
    Bus.on("open-problem", (ev) => this.openProblem(ev.id));
    addEventListener("resize", () => this.layoutEmbeds());
    Bus.on("resize", () => this.layoutEmbeds());
    this.initOverlay();
    this.initActivity();

    Bus.on("auth", (a) => { this.auth = a; this.renderAccount(); });
    Bus.on("judge", (ev) => { for (const t of this.tabs) if (t.kind === "problem" && t.id === ev.problem_id) t.onJudge(ev); });
    this.renderAccount();
    if (DESKTOP) window.boj.auth().then((a) => { this.auth = a; this.renderAccount(); }).catch(() => {});
  },

  get(key) { return this.tabs.find((t) => t.key === key); },
  add(tab, activate = false) {
    this.tabs.push(tab);
    tab.el.hidden = true;
    $("#content").appendChild(tab.el);
    this.renderTabs();
    if (activate) this.activate(tab.key);
  },
  openProblem(id) {
    const key = `p${id}`;
    if (!this.get(key)) this.add(new ProblemTab(id));
    this.activate(key);
    this.save();
  },
  _webSeq: 0,
  nextWebSeq() { return ++this._webSeq; },
  openWeb(url) {
    if (!DESKTOP) { window.open(url, "_blank"); return; }
    const tab = new WebTab(url, this.nextWebSeq());
    this.add(tab, true);
    this.save();
  },
  activate(key) {
    const tab = this.get(key) || this.home;
    for (const t of this.tabs) t.el.hidden = t !== tab;
    this.active = tab.key;
    tab.onShow?.();
    this.renderTabs();
    this.save();
    this.layoutEmbeds();
  },

  /* 활성 문제 탭의 BOJ 뷰(문제/채점 현황)를 HTML 자리표시 위에 정렬. 가려야 할 땐 빈 목록 */
  dragging: false,
  _layoutPending: false,
  layoutEmbeds() {
    if (!DESKTOP || this._layoutPending) return;
    this._layoutPending = true;
    requestAnimationFrame(() => {
      this._layoutPending = false;
      const t = this.get(this.active);
      const blocked = this.dragging || !$("#overlay").hidden || !$("#modal").hidden;
      window.boj.layout(!blocked && t && t.embedRects ? t.embedRects() : []);
    });
  },
  close(key) {
    const i = this.tabs.findIndex((t) => t.key === key);
    if (i < 0) return;
    const [t] = this.tabs.splice(i, 1);
    if (t.onClose) t.onClose(); else t.editor?.dispose();
    t.el.remove();
    if (this.active === key) this.activate((this.tabs[i] || this.tabs[i - 1] || this.home).key);
    this.renderTabs();
    this.save();
  },
  cycle(d) {
    const i = this.tabs.findIndex((t) => t.key === this.active);
    this.activate(this.tabs[(i + d + this.tabs.length) % this.tabs.length].key);
  },
  save() {
    store.set("openTabs", this.tabs.filter((t) => t.closable).map((t) => (t.kind === "web" ? { web: t.url } : t.id)));
    store.set("activeTab", this.active);
  },
  renderTabs() {
    const item = (t) => `<div class="tab-item ${t.key === this.active ? "active" : ""} k-${t.kind}" data-key="${t.key}" role="tab" title="${esc(t.kind === "web" ? t.url : t.title)}">
      ${t.tabLabel()}${t.closable ? `<button class="x" data-close="${t.key}" title="닫기 (Ctrl+W)">×</button>` : ""}</div>`;
    const fixed = this.tabs.filter((t) => !t.closable);
    const webs = this.tabs.filter((t) => t.kind === "web"), probs = this.tabs.filter((t) => t.kind === "problem");
    $("#tablist").innerHTML = fixed.map(item).join("") +
      (webs.length ? `<div class="tab-sep">사이트 <span class="muted">${webs.length}</span></div>` + webs.map(item).join("") : "") +
      `<div class="tab-sep">문제 ${probs.length ? `<span class="muted">${probs.length}</span>` : ""}</div>` +
      (probs.length ? probs.map(item).join("") : `<p class="muted tab-empty">위에 문제 번호를 입력해서 탭을 여세요.</p>`);
  },

  /* ---------- 계정 ---------- */
  renderAccount() {
    const a = this.auth;
    if (!DESKTOP) { $("#account").innerHTML = `<p class="muted">브라우저 모드 (로그인·제출 불가)</p>`; return; }
    $("#account").innerHTML = `
      <div class="acc-row"><span>백준</span>${a.boj ? `<b>${esc(a.boj)}</b>` : `<button data-login="boj">로그인</button>`}</div>
      <div class="acc-row"><span>solved.ac</span>${a.solved ? `<b>${esc(a.solved)}</b>` : `<button data-login="solved">로그인</button>`}</div>
      ${a.boj || a.solved ? `<button class="link" data-logout>로그아웃</button>` : ""}`;
  },
  async login(which) {
    if (!DESKTOP) return;
    const a = await window.boj.login(which);
    this.auth = a; this.renderAccount();
  },
  async logout() {
    this.auth = await window.boj.logout(); this.renderAccount();
    Bus.emit("auth", this.auth);
  },

  /* ---------- 오버레이 (숨겨진 브라우저를 창 안에 표시) ---------- */
  initOverlay() {
    const send = () => {
      if ($("#overlay").hidden) return;
      const r = $("#ov-host").getBoundingClientRect();
      window.boj.overlayBounds({ x: r.left, y: r.top, width: r.width, height: r.height });
    };
    Bus.on("overlay", (ev) => {
      $("#overlay").hidden = !ev.open;
      this.layoutEmbeds();
      if (ev.open) {
        $("#ov-title").textContent = ev.title || "";
        $("#ov-msg").textContent = ev.message ? ` — ${ev.message}` : "";
        requestAnimationFrame(send);
      }
    });
    Bus.on("resize", () => requestAnimationFrame(send));
    addEventListener("resize", () => requestAnimationFrame(send));
    $("#ov-close").addEventListener("click", () => window.boj.closeOverlay());
  },

  /* ---------- 공부 시간 측정 ---------- */
  initActivity() {
    let last = Date.now();
    const mark = () => (last = Date.now());
    ["keydown", "mousemove", "mousedown", "wheel"].forEach((ev) => addEventListener(ev, mark, { passive: true }));
    const TICK = 30;
    setInterval(() => {
      const t = this.get(this.active);
      if (!t || t.kind !== "problem" || document.hidden || !document.hasFocus()) return;
      if (Date.now() - last > 3 * 60 * 1000) return; // 3분 이상 입력이 없으면 자리 비움
      postJSON("/api/history/activity", { problem_id: t.id, seconds: TICK }).catch(() => {});
    }, TICK * 1000);
  },
};

Shell.init();
