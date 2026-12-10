// 창 안에 '보이게' 띄운 BOJ / solved.ac 페이지에서 실행되는 함수들.
// BOJ 쪽 함수는 네트워크 요청을 하지 않고, 지금 화면에 떠 있는 문서(document)만 읽는다.
// main 프로세스가 `(${fn})(...args)` 형태로 executeJavaScript 에 넣는다 → 외부 변수 참조 금지.

// 문제 페이지(/problem/{id})에서 로컬 채점에 필요한 정보만 읽기
function bojReadProblem(id) {
  const title = document.querySelector("#problem_title");
  if (!title) return { error: document.title || "문제 페이지가 아닙니다" };
  const td = [...document.querySelectorAll("#problem-info tbody td")].map((t) => t.textContent.trim());
  const samples = [];
  for (let i = 1; ; i++) {
    const inp = document.getElementById(`sample-input-${i}`);
    if (!inp) break;
    const out = document.getElementById(`sample-output-${i}`);
    samples.push({ input: inp.textContent.replace(/\r\n/g, "\n"), output: out ? out.textContent.replace(/\r\n/g, "\n") : "" });
  }
  const timeText = td[0] || "", memText = td[1] || "";
  const labels = [...document.querySelectorAll(".problem-label")].map((l) => l.textContent.trim()).join(" ");
  return {
    id, url: location.href,
    title: title.textContent.trim(),
    time_text: timeText, memory_text: memText,
    time_limit: parseFloat((timeText.match(/([\d.]+)\s*초/) || [])[1]) || 2,
    memory_limit: parseInt((memText.match(/(\d+)\s*MB/) || [])[1]) || 256,
    extra_time: !timeText.includes("추가 시간 없음"),
    samples,
    special_judge: labels.includes("스페셜 저지"),
  };
}

// 로그인 상태: 사용자 이름 / 로그아웃 상태(null) / 알 수 없음(undefined → 판단 보류)
function bojPageAuth() {
  const u = document.querySelector("a.username");
  if (u && u.textContent.trim()) return { user: u.textContent.trim() };
  if (document.querySelector("a[href^='/login']")) return { user: null };
  return {};
}

// /submit/{id} 페이지: 언어·코드만 채운다. 제출 버튼은 사용자가 직접 누른다.
function bojFillSubmit(code, languageId) {
  if (location.pathname.startsWith("/login")) return { state: "login" };
  const form = document.querySelector("form#submit_form") || document.querySelector("textarea[name=source]")?.form;
  if (!form) return { state: "noform", text: document.body.innerText.slice(0, 300) };
  const sel = form.querySelector("select[name=language]");
  if (sel) {
    sel.value = String(languageId);
    sel.dispatchEvent(new Event("change", { bubbles: true }));
    if (window.jQuery) window.jQuery(sel).trigger("chosen:updated").trigger("change");
  }
  const cmEl = document.querySelector(".CodeMirror");
  if (cmEl && cmEl.CodeMirror) cmEl.CodeMirror.setValue(code);
  const ta = form.querySelector("textarea[name=source]");
  if (ta) ta.value = code;
  const btn = form.querySelector("#submit_button, button[type=submit]");
  if (btn) btn.scrollIntoView({ block: "center" });
  return { state: "filled", langOk: !sel || sel.value === String(languageId) };
}

// 채점 현황 페이지에 떠 있는 표 읽기 (BOJ 페이지가 스스로 실시간 갱신한다)
function bojReadStatus() {
  return [...document.querySelectorAll("#status-table tbody tr[id^=solution-]")].map((tr) => {
    const c = tr.children;
    const res = tr.querySelector(".result-text");
    const cls = res ? ([...res.classList].find((x) => x.startsWith("result-") && x !== "result-text") || "") : "";
    const ts = tr.querySelector("[data-timestamp]");
    return {
      solution_id: +tr.id.slice(9),
      user: c[1]?.textContent.trim() || "",
      problem_id: +(c[2]?.textContent.trim() || 0),
      result_text: res ? res.textContent.trim() : "",
      result_class: cls.replace("result-", ""),
      memory_kb: parseInt(tr.querySelector(".memory")?.textContent) || null,
      time_ms: parseInt(tr.querySelector(".time")?.textContent) || null,
      language: c[7]?.textContent.trim() || "",
      submitted_at: ts ? +ts.dataset.timestamp : null,
    };
  });
}

// solved.ac 공개 API (solved.ac 사이트 자체가 쓰는 v4)
async function solvedApi(path) {
  const r = await fetch(path, { credentials: "include", headers: { Accept: "application/json" } });
  const ct = r.headers.get("content-type") || "";
  if (!ct.includes("json")) return { __status: r.status, __blocked: true };
  return { __status: r.status, data: await r.json() };
}

module.exports = { bojReadProblem, bojPageAuth, bojFillSubmit, bojReadStatus, solvedApi };
