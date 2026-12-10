// BOJ IDE 데스크톱 셸
//  - Python 백엔드(샌드박스/기록)를 자식 프로세스로 띄우고 메인 창에 앱 UI를 로드
//  - BOJ 페이지는 숨기지 않고 '창 안에 보이게' 임베드한다 (WebContentsView)
//      · 문제 탭 왼쪽 = 실제 BOJ 문제 페이지 (헤더/푸터만 CSS로 숨김), 예제는 화면의 DOM에서 읽음
//      · 제출 = 같은 창 안에 BOJ 제출 페이지를 띄우고 코드/언어만 채움 → 사용자가 직접 제출
//      · 채점 현황 = BOJ 채점 현황 페이지(스스로 실시간 갱신)를 패널에 띄우고, 화면의 표를 읽어 기록
//    앱이 BOJ에 별도 요청(fetch/XHR/주기적 새로고침)을 보내지 않는다.
//  - solved.ac 는 공개 API(v4)를 실제 브라우저 세션으로 호출
//  - 비밀번호는 사용자가 BOJ/solved.ac 페이지에 직접 입력하며 앱은 읽거나 저장하지 않는다
"use strict";
const { app, BrowserWindow, WebContentsView, ipcMain, session, shell } = require("electron");
const path = require("path");
const net = require("net");
const fs = require("fs");
const { spawn } = require("child_process");
const inj = require("./inject");

const ROOT = path.resolve(__dirname, "..");
const PARTITION = "persist:boj";
const BOJ = "https://acmicpc.net"; // 2026-12 기준 www → 루트 도메인으로 301
const SOLVED = "https://solved.ac";
const SELFTEST = process.argv.includes("--selftest");
const PYPY3_LANG = 73;
const HIDE_CSS = `
  .header, .footer-v3, .problem-menu, ul.problem-menu, .pace, #logout_form { display: none !important; }
  .wrapper > .container.content { padding-top: 12px !important; width: auto !important; max-width: none !important; }
  body { padding-top: 0 !important; }
`;

let win = null, backend = null, port = 0;
const views = {};          // 고정 뷰: solved(숨김, API용), auth(로그인 오버레이), submit(제출 오버레이)
const embeds = new Map();  // key → WebContentsView  ("prob:<id>", "status:<id>")
const state = { bojUser: undefined, solvedHandle: null, overlay: null, userCache: new Map(), tags: null };
const watching = new Map(); // solution_id → { problemId, started }
const STATE_FILE = () => path.join(app.getPath("userData"), "state.json");

/* ------------------------------------------------------------------ 공통 */
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(`[boj ${new Date().toTimeString().slice(0, 8)}]`, ...a);
const send = (ev) => { if (win && !win.isDestroyed()) win.webContents.send("boj:event", ev); };
function loadState() { try { Object.assign(state, JSON.parse(fs.readFileSync(STATE_FILE(), "utf8"))); } catch {} }
function saveState() { try { fs.writeFileSync(STATE_FILE(), JSON.stringify({ bojUser: state.bojUser ?? null })); } catch {} }

function freePort() {
  return new Promise((res) => { const s = net.createServer(); s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => res(p)); }); });
}
async function startBackend() {
  port = await freePort();
  backend = spawn("uv", ["run", "--project", ROOT, "boj-ide", "--port", String(port)], { cwd: ROOT, windowsHide: true });
  backend.stdout.on("data", (d) => process.stdout.write(`[py] ${d}`));
  backend.stderr.on("data", (d) => process.stdout.write(`[py] ${d}`));
  for (let i = 0; i < 150; i++) {
    try { const r = await fetch(`http://127.0.0.1:${port}/api/health`); if (r.ok) return; } catch {}
    await sleep(200);
  }
  throw new Error("백엔드가 시작되지 않았습니다");
}
const api = (p, body) => fetch(`http://127.0.0.1:${port}${p}`, body === undefined ? {} : {
  method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
}).then((r) => r.json()).catch((e) => ({ error: String(e) }));

function loadAndWait(wc, url, timeout = 30000) {
  return new Promise((resolve, reject) => {
    const done = () => { cleanup(); resolve(wc.getURL()); };
    const fail = (_e, code, desc, _u, isMain) => { if (isMain && code !== -3) { cleanup(); reject(new Error(desc)); } };
    const t = setTimeout(() => { cleanup(); resolve(wc.getURL()); }, timeout);
    const cleanup = () => { clearTimeout(t); wc.off("dom-ready", done); wc.off("did-fail-load", fail); };
    wc.on("dom-ready", done); wc.on("did-fail-load", fail);
    wc.loadURL(url).catch(() => {});
  });
}
function run(wc, fn, ...args) {
  const p = wc.executeJavaScript(`(${fn.toString()})(...${JSON.stringify(args)})`, true);
  return Promise.race([p, sleep(20000).then(() => { throw new Error("페이지 응답 시간 초과"); })]);
}
const isBoj = (u) => { try { return new URL(u).hostname.endsWith("acmicpc.net"); } catch { return false; } };
const bojPath = (u) => { try { return new URL(u).pathname; } catch { return ""; } };

function newView() {
  // backgroundThrottling:false → 패널에 안 보일 때도 BOJ 채점 현황 페이지의 실시간 갱신(Pusher)이 멈추지 않게
  const v = new WebContentsView({ webPreferences: { partition: PARTITION, contextIsolation: true, sandbox: true, backgroundThrottling: false } });
  v.setBounds({ x: 0, y: 0, width: 0, height: 0 });
  win.contentView.addChildView(v);
  return v;
}

// BOJ 페이지를 로드할 때마다: (문제/채점 패널이면) 헤더/푸터 숨김 + 로그인 상태 갱신
function decorateBoj(v, hide = true) {
  v.webContents.on("dom-ready", async () => {
    const url = v.webContents.getURL();
    if (!isBoj(url)) return;
    if (hide) v.webContents.insertCSS(HIDE_CSS).catch(() => {});
    try {
      const a = await run(v.webContents, inj.bojPageAuth);
      if ("user" in a && a.user !== state.bojUser) { state.bojUser = a.user; saveState(); state.userCache.clear(); emitAuth(); }
    } catch {}
  });
}

/* ------------------------------------------------------------------ 오버레이 (로그인/제출) */
let overlayWaiter = null;
function showOverlay(name, title, message) {
  state.overlay = name;
  win.contentView.addChildView(views[name]); // 맨 위로
  send({ type: "overlay", open: true, title, message });
}
function hideOverlay(reason = "done") {
  if (!state.overlay) return;
  views[state.overlay].setBounds({ x: 0, y: 0, width: 0, height: 0 });
  state.overlay = null;
  send({ type: "overlay", open: false });
  if (overlayWaiter) { const w = overlayWaiter; overlayWaiter = null; w(reason); }
}
// 페이지를 창 안에 보여주고 check() 가 참이 되거나 사용자가 닫을 때까지 대기
async function userGate(name, url, title, message, check, intervalMs = 1200) {
  if (url) await loadAndWait(views[name].webContents, url).catch(() => {});
  showOverlay(name, title, message);
  return new Promise((resolve) => {
    let timer = null;
    overlayWaiter = (reason) => { clearInterval(timer); resolve(reason); };
    if (check) timer = setInterval(async () => { try { if (await check()) hideOverlay("done"); } catch {} }, intervalMs);
  });
}

/* ------------------------------------------------------------------ solved.ac */
async function solved(apiPath) {
  const wc = views.solved.webContents;
  let origin = ""; try { origin = new URL(wc.getURL()).origin; } catch {}
  if (origin !== SOLVED) await loadAndWait(wc, `${SOLVED}/robots.txt`, 15000);
  let r = await run(wc, inj.solvedApi, apiPath);
  if (r.__blocked) {
    // Cloudflare 확인이 필요하면 사용자에게 solved.ac 페이지를 보여주고 직접 통과하게 한다
    await userGate("solved", `${SOLVED}/ko`, "solved.ac 확인",
      "solved.ac 보안 확인이 필요합니다. 페이지가 열리면 '닫기'를 누르세요.",
      async () => !(await run(wc, inj.solvedApi, "/api/v4/tags")).__blocked);
    r = await run(wc, inj.solvedApi, apiPath);
  }
  if (r.__blocked) throw new Error("solved.ac 에 접근할 수 없습니다");
  return r;
}
let solvedQueue = Promise.resolve();
const solvedSerial = (p) => (solvedQueue = solvedQueue.catch(() => {}).then(() => solved(p)));

const bonus = (n) => Math.round(250 * (1 - Math.pow(0.9975, n)));
async function solvedUser(handle, force = false) {
  const c = state.userCache.get(handle);
  if (c && !force && Date.now() - c.at < 60000) return c.data;
  const r = await solvedSerial(`/api/v4/users/${encodeURIComponent(handle)}`);
  if (r.__status !== 200) return null;
  const u = r.data;
  const data = {
    handle: u.handle, tier: u.tier, rating: u.rating, class: u.class, classPlus: u.classPlus,
    solvedCount: u.solvedCount, ratingByProblemsSum: u.ratingByProblemsSum, ratingByClass: u.ratingByClass,
    ratingBySolvedCount: u.ratingBySolvedCount, ratingProblemsCutoff: u.ratingProblemsCutoff,
    histogram: u.ratingProblemsHistogram || [], currentStreak: u.currentStreak, maxStreak: u.maxStreak,
  };
  state.userCache.set(handle, { at: Date.now(), data });
  return data;
}
async function tagNames() {
  if (state.tags) return state.tags;
  const r = await solvedSerial("/api/v4/tags");
  const m = {};
  for (const t of r.data?.tags || []) m[t.key] = t.names?.ko || t.key;
  return (state.tags = m);
}
function ratingGain(user, level, alreadySolved, givesNoRating) {
  if (!user || alreadySolved) return 0;
  const n = user.solvedCount || 0;
  const solvedBonus = givesNoRating ? 0 : bonus(n + 1) - bonus(n);
  if (givesNoRating || !level) return solvedBonus;
  const hist = user.histogram || [];
  const count = hist.reduce((a, b) => a + b, 0);
  if (count < 100) return level + solvedBonus;
  const min = Math.max(0, hist.findIndex((c) => c > 0));
  return Math.max(0, level - min) + solvedBonus;
}
const handleNow = () => state.solvedHandle || state.bojUser || null;
async function problemMeta(id) {
  const handle = handleNow();
  const [p, tags] = await Promise.all([solvedSerial(`/api/v4/problems/${id}`), tagNames().catch(() => ({}))]);
  if (p.__status !== 200) return { error: "solved.ac 에 없는 문제" };
  const pr = p.data;
  let user = null, mine = false;
  if (handle) {
    user = await solvedUser(handle).catch(() => null);
    const s = await solvedSerial(`/api/v4/problems?page=1&q=${encodeURIComponent(`id:${id} s@${handle}`)}`).catch(() => null);
    mine = !!(s && s.data && s.data.total > 0);
  }
  return {
    id, level: pr.level, givesNoRating: !!pr.givesNoRating,
    title: (pr.titles || []).find((t) => t.language === "ko")?.title || (pr.titles || [])[0]?.title,
    tags: (pr.tags || []).map((t) => tags[t.key] || t.key),
    solvedByMe: mine, handle,
    gain: user ? ratingGain(user, pr.level, mine, pr.givesNoRating) : null,
  };
}

/* ------------------------------------------------------------------ 로그인 */
function emitAuth() { send({ type: "auth", boj: state.bojUser ?? null, solved: state.solvedHandle }); }
async function refreshSolvedAuth() {
  try { const r = await solvedSerial("/api/v4/me"); state.solvedHandle = r.__status === 200 ? (r.data.handle || r.data.user?.handle || null) : null; }
  catch { state.solvedHandle = null; }
  emitAuth();
  return { boj: state.bojUser ?? null, solved: state.solvedHandle };
}
async function loginBoj() {
  const wc = views.auth.webContents;
  const r = await userGate("auth", `${BOJ}/login?next=%2F`, "백준 로그인",
    "백준 계정으로 로그인하세요. 비밀번호는 백준 페이지에 직접 입력되며 앱은 저장하지 않습니다.",
    async () => isBoj(wc.getURL()) && !bojPath(wc.getURL()).startsWith("/login") && !!(await run(wc, inj.bojPageAuth)).user);
  // 열려 있는 문제 페이지들을 새로 고쳐 로그인 상태를 반영
  for (const [k, v] of embeds) if (k.startsWith("prob:")) v.webContents.reload();
  return { result: r, ...(await refreshSolvedAuth()) };
}
async function loginSolved() {
  const wc = views.auth.webContents;
  const r = await userGate("auth", `${SOLVED}/ko/login?redirect=%2Fko`, "solved.ac 로그인", "solved.ac 에 로그인하세요.",
    async () => wc.getURL().startsWith(SOLVED) && (await run(wc, inj.solvedApi, "/api/v4/me")).__status === 200);
  state.userCache.clear();
  return { result: r, ...(await refreshSolvedAuth()) };
}
async function logout() {
  await session.fromPartition(PARTITION).clearStorageData({ storages: ["cookies"] });
  state.bojUser = null; state.solvedHandle = null; saveState(); state.userCache.clear();
  for (const [k, v] of embeds) if (k.startsWith("prob:")) v.webContents.reload();
  emitAuth();
  return { boj: null, solved: null };
}

/* ------------------------------------------------------------------ 임베드 (문제 / 채점 현황) */
const isSolved = (u) => { try { return new URL(u).hostname.endsWith("solved.ac"); } catch { return false; } };
const isInternal = (u) => isBoj(u) || isSolved(u);
// BOJ 문제 페이지 링크면 문제 번호 (acmicpc.net/problem/N, www 포함)
// + solved.ac 문제 페이지 (/ko/p/N, /p/N) 도 같은 문제로 본다
const problemIdOf = (u) => {
  let m = null;
  if (isBoj(u)) m = bojPath(u).match(/^\/problem\/(\d+)\/?$/);
  else if (isSolved(u)) m = bojPath(u).match(/^(?:\/[a-z]{2})?\/p\/(\d+)\/?$/);
  return m ? +m[1] : null;
};
// 앱 밖으로 나가는 링크: BOJ/solved.ac 는 내부 웹 탭, 나머지만 기본 브라우저
function openElsewhere(url) {
  if (isInternal(url)) send({ type: "open-web", url });
  else if (/^https?:\/\//.test(url)) shell.openExternal(url);
}

function routeNavigation(v, key) {
  const handler = (url) => {
    const pid = problemIdOf(url);
    if (pid) { if (`prob:${pid}` !== key) send({ type: "open-problem", id: pid }); return true; }
    if (isBoj(url) && bojPath(url).startsWith("/login")) { loginBoj(); return true; }
    openElsewhere(url);
    return true;
  };
  v.webContents.on("will-navigate", (e, url) => {
    const cur = v.webContents.getURL();
    if (url.split("#")[0] === cur.split("#")[0]) return; // 같은 페이지 안 이동
    if (key.startsWith("status:") && isBoj(url) && bojPath(url).startsWith("/status")) return; // 채점 현황 페이지 이동 허용
    e.preventDefault();
    handler(url);
  });
  v.webContents.setWindowOpenHandler(({ url }) => { handler(url); return { action: "deny" }; });
}

/* ---------- 웹 탭: 백준 / solved.ac 사이트를 그대로 띄우는 내부 탭 ---------- */
function embedWeb(key, url) {
  if (embeds.has(key)) return;
  if (!isInternal(url)) url = `${BOJ}/`;
  const v = newView();
  const wc = v.webContents;
  decorateBoj(v, false);
  let lastUrl = url;
  const navInfo = () => {
    if (!problemIdOf(wc.getURL())) lastUrl = wc.getURL();
    send({
      type: "web-nav", key, url: wc.getURL(), title: wc.getTitle(),
      canGoBack: wc.navigationHistory.canGoBack(), canGoForward: wc.navigationHistory.canGoForward(),
    });
  };
  // 문제 페이지로 가려는 이동은 가로채서 문제 탭으로 연다
  wc.on("will-navigate", (e, to) => {
    const pid = problemIdOf(to);
    if (pid) { e.preventDefault(); send({ type: "open-problem", id: pid }); return; }
    if (!isInternal(to)) { e.preventDefault(); openElsewhere(to); }
  });
  wc.on("will-redirect", (e, to) => {
    const pid = problemIdOf(to);
    if (pid) { e.preventDefault(); send({ type: "open-problem", id: pid }); }
  });
  // SPA(solved.ac) 내부 이동은 will-navigate 가 안 불리므로 이동 후에 감지 → 이전 페이지로 되돌리고 문제 탭
  wc.on("did-navigate-in-page", (_e, to, isMain) => {
    const pid = isMain && problemIdOf(to);
    if (pid) {
      send({ type: "open-problem", id: pid });
      // SPA 라우터가 처리하도록 페이지 안에서 뒤로가기 (목록 위치 유지)
      wc.executeJavaScript("history.length > 1 ? (history.back(), true) : false", true)
        .then((ok) => { if (!ok) wc.loadURL(lastUrl || `${SOLVED}/ko`); })
        .catch(() => wc.loadURL(lastUrl || `${SOLVED}/ko`));
      return;
    }
    navInfo();
  });
  wc.on("did-navigate", navInfo);
  wc.on("page-title-updated", navInfo);
  wc.setWindowOpenHandler(({ url: to }) => {
    const pid = problemIdOf(to);
    if (pid) send({ type: "open-problem", id: pid }); else openElsewhere(to);
    return { action: "deny" };
  });
  // solved.ac 로그인/로그아웃을 이 탭에서 했을 수 있으니 상태 갱신
  let t = null;
  wc.on("did-navigate", () => { if (isSolved(wc.getURL())) { clearTimeout(t); t = setTimeout(() => refreshSolvedAuth(), 1500); } });
  embeds.set(key, v);
  wc.loadURL(url);
}
function webCommand(key, cmd, arg) {
  const v = embeds.get(key);
  if (!v) return;
  const wc = v.webContents;
  if (cmd === "back" && wc.navigationHistory.canGoBack()) wc.navigationHistory.goBack();
  if (cmd === "forward" && wc.navigationHistory.canGoForward()) wc.navigationHistory.goForward();
  if (cmd === "reload") wc.reload();
  if (cmd === "load" && typeof arg === "string") {
    const pid = problemIdOf(arg);
    if (pid) send({ type: "open-problem", id: pid });
    else if (isInternal(arg)) wc.loadURL(arg);
    else openElsewhere(arg);
  }
}

function embedProblem(key, id) {
  if (embeds.has(key)) return;
  const v = newView();
  decorateBoj(v);
  routeNavigation(v, key);
  v.webContents.on("dom-ready", async () => {
    if (bojPath(v.webContents.getURL()) !== `/problem/${id}`) return;
    try { send({ type: "problem", key, id, data: await run(v.webContents, inj.bojReadProblem, id) }); }
    catch (e) { send({ type: "problem", key, id, data: { error: String(e.message || e) } }); }
  });
  v.webContents.on("did-fail-load", (_e, code, desc, _u, isMain) => {
    if (isMain && code !== -3) send({ type: "problem", key, id, data: { error: `불러오기 실패: ${desc}` } });
  });
  embeds.set(key, v);
  v.webContents.loadURL(`${BOJ}/problem/${id}`);
}

function adoptStatusView(problemId, v) {
  const key = `status:${problemId}`;
  const old = embeds.get(key);
  if (old && old !== v) { win.contentView.removeChildView(old); old.webContents.close(); }
  embeds.set(key, v);
  v.setBounds({ x: 0, y: 0, width: 0, height: 0 });
  if (!v.__decorated) { decorateBoj(v); routeNavigation(v, key); v.__decorated = true; }
  v.webContents.insertCSS(HIDE_CSS).catch(() => {});
  send({ type: "status-view", problem_id: problemId });
  startWatch();
}

async function openStatus(problemId) {
  const key = `status:${problemId}`;
  if (embeds.has(key)) { embeds.get(key).webContents.reload(); return true; }
  const user = state.bojUser;
  const q = new URLSearchParams({ problem_id: problemId, ...(user ? { user_id: user } : {}), language_id: -1, result_id: -1 });
  const v = newView();
  v.__decorated = true; decorateBoj(v); routeNavigation(v, key);
  embeds.set(key, v);
  await loadAndWait(v.webContents, `${BOJ}/status?${q}`).catch(() => {});
  adoptStatusView(problemId, v);
  const r = await api(`/api/history/submissions?problem_id=${problemId}&limit=20`);
  for (const s of r.items || []) if (s.verdict === "WAIT" || s.verdict === "JUDGING") watching.set(s.solution_id, { problemId, started: Date.now() });
  startWatch();
  return true;
}

function layoutEmbeds(list) {
  const shown = new Set();
  for (const { key, rect } of list || []) {
    const v = embeds.get(key);
    if (!v || !rect || rect.width < 2 || rect.height < 2) continue;
    v.setBounds({ x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height) });
    shown.add(key);
  }
  for (const [k, v] of embeds) if (!shown.has(k)) v.setBounds({ x: 0, y: 0, width: 0, height: 0 });
  if (state.overlay) win.contentView.addChildView(views[state.overlay]); // 오버레이는 항상 맨 위
}
function closeEmbed(key) {
  const v = embeds.get(key);
  if (!v) return;
  embeds.delete(key);
  win.contentView.removeChildView(v);
  v.webContents.close();
}

/* ------------------------------------------------------------------ 제출 */
function waitNav(wc, pred) {
  return new Promise((resolve) => {
    const on = (_e, url) => { if (pred(url)) { wc.off("did-navigate", on); resolve(url); } };
    wc.on("did-navigate", on);
  });
}
let submitting = false;
async function submit({ problemId, code, languageId = PYPY3_LANG, title, level }) {
  if (submitting) return { error: "이미 제출 창이 열려 있습니다" };
  submitting = true;
  try {
    const v = views.submit;
    const wc = v.webContents;
    await loadAndWait(wc, `${BOJ}/submit/${problemId}`);
    if (bojPath(wc.getURL()).startsWith("/login")) return { error: "login" };
    wc.insertCSS(HIDE_CSS).catch(() => {});
    const fill = await run(wc, inj.bojFillSubmit, code, languageId);
    if (fill.state === "login") return { error: "login" };
    if (fill.state === "noform") return { error: `제출할 수 없습니다: ${fill.text || ""}`.trim() };

    const navP = waitNav(wc, (u) => isBoj(u) && bojPath(u).startsWith("/status"));
    const gate = userGate("submit", null, `${problemId}번 제출`,
      fill.langOk ? "코드와 언어(PyPy3)를 채워 두었어요. 확인한 뒤 아래 제출 버튼을 누르세요."
                  : "코드를 채워 두었어요. 언어를 PyPy3로 선택한 뒤 제출 버튼을 누르세요.", null);
    const url = await Promise.race([navP, gate.then(() => null)]);
    if (!url) return { error: "cancelled" };
    hideOverlay("done");
    // 채점 현황 표가 그려질 때까지 (dom-ready 가 이미 지났을 수도 있으니 표를 직접 기다림)
    for (let i = 0; i < 40; i++) {
      const ok = await wc.executeJavaScript("!!document.querySelector('#status-table tbody tr')", true).catch(() => false);
      if (ok) break;
      await sleep(250);
    }

    const rows = await run(wc, inj.bojReadStatus).catch(() => []);
    const user = new URL(url).searchParams.get("user_id") || state.bojUser;
    if (user && user !== state.bojUser) { state.bojUser = user; saveState(); emitAuth(); }
    const row = rows.find((r) => r.problem_id === problemId && (!user || r.user === user)) || rows[0];
    if (!row) return { error: "제출 번호를 확인하지 못했습니다" };

    // 이 뷰는 이제 해당 문제의 '채점 현황' 패널로 쓰고, 다음 제출용 뷰를 새로 만든다
    views.submit = newView();
    adoptStatusView(problemId, v);

    await api("/api/history/submission", {
      solution_id: row.solution_id, problem_id: problemId, title, level, language: "PyPy3", code,
      submitted_at: row.submitted_at || Math.floor(Date.now() / 1000), verdict: "WAIT", result_text: row.result_text || "기다리는 중",
    });
    watching.set(row.solution_id, { problemId, started: Date.now() });
    startWatch();
    return { solutionId: row.solution_id };
  } finally { submitting = false; }
}

/* ------------------------------------------------------------------ 채점 현황 읽기 (화면 DOM만) */
const PENDING_RE = /기다리는 중|채점 준비|채점 중|대기/;
const PENDING_CLS = new Set(["wait", "compile", "judging", ""]);
const VERDICT = { ac: "AC", pac: "PAC", pe: "PE", wa: "WA", awa: "AWA", tle: "TLE", mle: "MLE", ole: "OLE", rte: "RE", ce: "CE", co: "CO", fail: "FAIL", del: "DEL" };
let watchTimer = null;
function startWatch() { if (!watchTimer) watchTimer = setInterval(watchOnce, 1000); }
async function watchOnce() {
  if (!watching.size) { clearInterval(watchTimer); watchTimer = null; return; }
  const byPid = new Map();
  for (const [sid, w] of watching) (byPid.get(w.problemId) || byPid.set(w.problemId, []).get(w.problemId)).push(sid);
  for (const [pid, sids] of byPid) {
    const v = embeds.get(`status:${pid}`);
    if (!v) { log(`watch ${pid}: 채점 현황 뷰 없음`); continue; }
    let rows = [];
    try { rows = await run(v.webContents, inj.bojReadStatus); } catch (e) { log(`watch ${pid}: 읽기 실패 ${e.message}`); continue; }
    for (const sid of sids) {
      const row = rows.find((r) => r.solution_id === sid);
      const w = watching.get(sid);
      if (!row) { if (Date.now() - w.started > 30 * 60 * 1000) watching.delete(sid); continue; }
      const final = !PENDING_RE.test(row.result_text) && !PENDING_CLS.has(row.result_class);
      const verdict = final ? (VERDICT[row.result_class] || row.result_class.toUpperCase()) : "JUDGING";
      if (w.last === row.result_text) {
        // 안전장치: 실시간 갱신이 60초 넘게 멈춰 있으면 채점 현황 페이지를 '한 번만' 다시 연다 (주기적 새로고침 아님)
        if (!final && !w.reloaded && Date.now() - (w.changedAt || w.started) > 60000) {
          w.reloaded = true;
          log(`watch ${sid}: 60초간 변화 없음 → 채점 현황 1회 새로고침`);
          v.webContents.reload();
        }
        continue;
      }
      log(`watch ${sid}: "${row.result_text}" (${row.result_class})`);
      w.last = row.result_text;
      w.changedAt = Date.now();
      send({ type: "judge", ...row, problem_id: pid, verdict, final });
      if (final) {
        watching.delete(sid);
        await api("/api/history/submission", { solution_id: sid, problem_id: pid, verdict, result_text: row.result_text, time_ms: row.time_ms, memory_kb: row.memory_kb });
        if (verdict === "AC") { state.userCache.clear(); send({ type: "solved", problem_id: pid }); }
      } else {
        await api("/api/history/submission", { solution_id: sid, problem_id: pid, verdict, result_text: row.result_text });
      }
    }
  }
}

/* ------------------------------------------------------------------ IPC */
function handle(ch, fn) {
  ipcMain.handle(ch, async (e, ...a) => {
    if (!win || e.sender !== win.webContents) throw new Error("forbidden");
    return fn(...a);
  });
}
handle("boj:embedProblem", (key, id) => embedProblem(key, +id));
handle("boj:embedWeb", (key, url) => embedWeb(key, String(url || "")));
handle("boj:webCommand", (key, cmd, arg) => webCommand(key, cmd, arg));
handle("boj:reloadEmbed", (key) => embeds.get(key)?.webContents.reload());
handle("boj:layout", (list) => layoutEmbeds(list));
handle("boj:closeEmbed", (key) => closeEmbed(key));
handle("boj:openStatus", (pid) => openStatus(+pid));
handle("boj:meta", (id) => problemMeta(+id));
handle("boj:user", async (force) => { const h = handleNow(); return h ? solvedUser(h, !!force) : null; });
handle("boj:auth", () => refreshSolvedAuth());
handle("boj:login", (which) => (which === "solved" ? loginSolved() : loginBoj()));
handle("boj:logout", () => logout());
handle("boj:submit", (args) => submit(args));
handle("boj:overlayBounds", (rect) => {
  if (!state.overlay) return;
  views[state.overlay].setBounds({ x: Math.round(rect.x), y: Math.round(rect.y), width: Math.max(0, Math.round(rect.width)), height: Math.max(0, Math.round(rect.height)) });
});
handle("boj:closeOverlay", () => hideOverlay("cancelled"));
handle("boj:openExternal", (url) => { if (/^https:\/\//.test(url)) shell.openExternal(url); });

/* ------------------------------------------------------------------ 시작 */
async function createWindow() {
  const ses = session.fromPartition(PARTITION);
  ses.setUserAgent(ses.getUserAgent().replace(/\s(Electron|boj-ide-desktop)\/\S+/g, ""));
  win = new BrowserWindow({
    width: 1560, height: 960, minWidth: 1000, minHeight: 640, title: "BOJ IDE", backgroundColor: "#1e1e1e",
    autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, "preload.js"), contextIsolation: true, sandbox: true },
  });
  const appOrigin = `http://127.0.0.1:${port}`;
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https:\/\//.test(url)) shell.openExternal(url); return { action: "deny" }; });
  win.webContents.on("will-navigate", (e, url) => { if (!url.startsWith(appOrigin)) e.preventDefault(); });
  for (const n of ["solved", "submit", "auth"]) views[n] = newView();
  decorateBoj(views.auth);
  for (const n of ["submit", "auth", "solved"]) {
    views[n].webContents.setWindowOpenHandler(({ url }) => { views[n].webContents.loadURL(url); return { action: "deny" }; });
  }
  win.on("resize", () => send({ type: "resize" }));
  await win.loadURL(`${appOrigin}/`);
}

async function selftest() {
  const out = {}, t0 = Date.now();
  const t = async (k, f) => {
    try { out[k] = await Promise.race([f(), sleep(40000).then(() => ({ error: "timeout" }))]); }
    catch (e) { out[k] = { error: String(e) }; }
    console.log(`[selftest] ${k} +${Date.now() - t0}ms ${JSON.stringify(out[k]).slice(0, 300)}`);
  };
  // 렌더러에서 1149 탭을 열게 하고, 임베드가 예제를 읽어 보내는지 확인
  await t("problem", () => new Promise((resolve) => {
    ipcMain.once("selftest:problem", (_e, d) => resolve(d));
    win.webContents.executeJavaScript(`
      Bus.on("problem", (ev) => { if (ev.id === 1149) window.__st = ev.data; });
      Shell.openProblem(1149);
      new Promise((r) => { const i = setInterval(() => { if (window.__st) { clearInterval(i); r(window.__st); } }, 200); })
        .then((d) => ({ title: d.title, samples: d.samples && d.samples.length, time: d.time_text, extra: d.extra_time, error: d.error }));
    `, true).then(resolve);
  }));
  await t("auth", () => ({ boj: state.bojUser ?? null }));
  await t("meta", () => problemMeta(1149));
  await t("user", () => solvedUser("solvedac"));
  await sleep(4000);
  const img = await win.webContents.capturePage();
  const shot = process.env.BOJIDE_SHOT || path.join(ROOT, "cache", "selftest.png");
  fs.mkdirSync(path.dirname(shot), { recursive: true });
  fs.writeFileSync(shot, img.toPNG());
  // capturePage 는 앱 UI만 찍으므로 임베드된 BOJ 페이지도 따로 저장
  const pv = embeds.get("prob:1149");
  if (pv) fs.writeFileSync(shot.replace(/\.png$/, "-embed.png"), (await pv.webContents.capturePage()).toPNG());
  out.bounds = pv ? pv.getBounds() : null;
  fs.writeFileSync(shot.replace(/\.png$/, ".json"), JSON.stringify(out, null, 1));
}

app.whenReady().then(async () => {
  try {
    loadState();
    await startBackend();
    await createWindow();
    if (SELFTEST) { await selftest(); app.quit(); return; }
    if (process.argv.includes("--selftest-web")) {
      const R = (js) => win.webContents.executeJavaScript(js, true);
      const tabs = () => R(`Shell.tabs.map((t) => t.key + "|" + (t.url || t.title || ""))`);
      const waitFor = async (fn, ms = 20000) => { for (let i = 0; i < ms / 250; i++) { const v = await fn(); if (v) return v; await sleep(250); } return null; };
      await R(`store.set("openTabs", []); Shell.tabs.filter((t) => t.closable).forEach((t) => Shell.close(t.key)); 0`);
      // 1) 백준 웹 탭 → 문제 링크 클릭
      await R(`Shell.openWeb(WEB_HOME.boj); 0`);
      const bojKey = await waitFor(() => [...embeds.keys()].find((k) => k.startsWith("web:")));
      const bwc = embeds.get(bojKey).webContents;
      await waitFor(() => bwc.executeJavaScript("document.readyState === 'complete'").catch(() => false));
      const clicked1 = await bwc.executeJavaScript(`(() => { const a = document.createElement('a'); a.href = '/problem/1000'; document.body.appendChild(a); a.click(); return a.href; })()`);
      const p1 = await waitFor(async () => (await tabs()).some((t) => t.startsWith("p1000|")));
      log(`selftest-web: 백준 탭에서 ${clicked1} 클릭 → 문제 탭 ${p1 ? "열림" : "안 열림"}, 웹 탭 URL ${bwc.getURL()}`);
      // 2) solved.ac 웹 탭 → 문제 목록에서 BOJ 문제 링크 클릭
      await R(`Shell.openWeb("https://solved.ac/ko/problems/level/6"); 0`);
      const sKey = await waitFor(() => [...embeds.keys()].filter((k) => k.startsWith("web:")).find((k) => k !== bojKey));
      const swc = embeds.get(sKey).webContents;
      const href = await waitFor(() => swc.executeJavaScript(`(() => { const a = [...document.querySelectorAll('a[href]')].find((x) => /\\/p\\/\\d+$/.test(x.getAttribute('href'))); return a ? a.href : null; })()`).catch(() => null));
      log(`selftest-web: solved.ac 문제 링크 후보 ${href}`);
      if (href) {
        await swc.executeJavaScript(`(() => { const a = [...document.querySelectorAll('a[href]')].find((x) => x.href === ${JSON.stringify(href)}); a.click(); })()`);
        await sleep(3000);
      }
      log(`selftest-web: 탭 목록 ${JSON.stringify(await tabs())}`);
      log(`selftest-web: solved 탭 URL ${swc.getURL()} / 제목 ${swc.getTitle()}`);
      const shot = process.env.BOJIDE_SHOT || path.join(ROOT, "cache", "selftest.png");
      fs.writeFileSync(shot.replace(/\.png$/, "-solved.png"), (await swc.capturePage()).toPNG());
      fs.writeFileSync(shot.replace(/\.png$/, "-app.png"), (await win.webContents.capturePage()).toPNG());
      await R(`store.set("openTabs", []); 0`);
      app.quit(); return;
    }
    if (process.argv.includes("--selftest-status")) {
      // DB에 '채점 중'으로 남은 제출을 채점 현황 페이지에서 읽어 확정하는지 확인
      await openStatus(+(process.argv.find((a) => a.startsWith("--pid="))?.slice(6) || 1000));
      for (let i = 0; i < 40 && watching.size; i++) await sleep(500);
      log(`selftest-status: 남은 감시 ${watching.size}건`);
      await sleep(1500);
      app.quit(); return;
    }
    emitAuth();
    refreshSolvedAuth();
  } catch (e) { console.error(e); app.quit(); }
});
app.on("window-all-closed", () => app.quit());
app.on("will-quit", () => { if (backend && !backend.killed) { try { spawn("taskkill", ["/pid", String(backend.pid), "/T", "/F"], { windowsHide: true }); } catch {} } });
