"use strict";
// 백준 / solved.ac 사이트를 그대로 띄우는 내부 탭.
// 문제 페이지(acmicpc.net/problem/N)로 가는 링크는 main 이 가로채 문제 탭으로 연다.
const WEB_HOME = { boj: "https://acmicpc.net/", solved: "https://solved.ac/ko" };

class WebTab {
  constructor(url, n) {
    this.n = n;
    this.key = `w${n}`;
    this.kind = "web";
    this.closable = true;
    this.embedKey = `web:${n}`;
    this.url = url;
    this.title = "";
    this.nav = { canGoBack: false, canGoForward: false };
    this.el = document.createElement("div");
    this.el.className = "page webtab";
    this.el.innerHTML = `
      <div class="webbar">
        <button class="mini" data-cmd="back" title="뒤로 (Alt+←)" disabled>←</button>
        <button class="mini" data-cmd="forward" title="앞으로 (Alt+→)" disabled>→</button>
        <button class="mini" data-cmd="reload" title="새로고침">↻</button>
        <form class="urlform"><input class="url" spellcheck="false" autocomplete="off"
          title="주소 또는 문제 번호를 입력하세요"></form>
        <button class="mini" data-home="boj" title="백준 홈">백준</button>
        <button class="mini" data-home="solved" title="solved.ac 홈">solved.ac</button>
      </div>
      <div class="embed-host web-host"><p class="muted">페이지를 불러오는 중…</p></div>`;
    this.q = (s) => this.el.querySelector(s);
    this.q(".url").value = url;
    this.el.addEventListener("click", (e) => {
      const c = e.target.closest("[data-cmd]"); if (c) window.boj.webCommand(this.embedKey, c.dataset.cmd);
      const h = e.target.closest("[data-home]"); if (h) window.boj.webCommand(this.embedKey, "load", WEB_HOME[h.dataset.home]);
    });
    this.q(".urlform").addEventListener("submit", (e) => {
      e.preventDefault();
      let v = this.q(".url").value.trim();
      if (/^\d{4,6}$/.test(v)) { Shell.openProblem(+v); return; } // 숫자만 넣으면 문제 탭
      if (!/^https?:\/\//.test(v)) v = "https://" + v;
      window.boj.webCommand(this.embedKey, "load", v);
    });
    Bus.on("web-nav", (ev) => { if (ev.key === this.embedKey) this.onNav(ev); });
    new ResizeObserver(() => Shell.layoutEmbeds()).observe(this.q(".web-host"));
    window.boj.embedWeb(this.embedKey, url);
  }

  site() { return /solved\.ac/.test(this.url) ? "solved" : "boj"; }
  tabLabel() {
    const s = this.site();
    return `<span class="site site-${s}">${s === "solved" ? "S" : "B"}</span>
      <span class="tl-text">${esc(this.title || (s === "solved" ? "solved.ac" : "백준"))}</span>`;
  }
  onNav(ev) {
    this.url = ev.url;
    this.title = (ev.title || "").replace(/\s*[-|]\s*(solved\.ac|Baekjoon Online Judge)$/i, "").trim();
    this.nav = ev;
    if (document.activeElement !== this.q(".url")) this.q(".url").value = ev.url;
    this.q("[data-cmd=back]").disabled = !ev.canGoBack;
    this.q("[data-cmd=forward]").disabled = !ev.canGoForward;
    Shell.renderTabs();
    Shell.save();
  }
  embedRects() {
    const b = this.q(".web-host").getBoundingClientRect();
    return [{ key: this.embedKey, rect: { x: b.left, y: b.top, width: b.width, height: b.height } }];
  }
  onKey(e) {
    if (e.altKey && e.key === "ArrowLeft") window.boj.webCommand(this.embedKey, "back");
    if (e.altKey && e.key === "ArrowRight") window.boj.webCommand(this.embedKey, "forward");
  }
  onClose() { window.boj.closeEmbed(this.embedKey); }
}
