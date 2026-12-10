# BOJ IDE

A dedicated Baekjoon (BOJ) IDE. It shows the problem on the left and an editor on the right, runs examples locally in a PyPy sandbox, submits in-window, shows live judging status, solved.ac rating, and study history.

## Run

```powershell
# Desktop app (login, submit, rating, all features)
cd desktop
fnm use        # .node-version (26.13.1)
npx electron .
```

```powershell
# Browser mode (view problems + run locally only)
uv run boj-ide          # http://127.0.0.1:8530
```

First time only:

```powershell
uv python install pypy-3.10.16 --install-dir runtimes
cd desktop; npm install
```

## Structure

| Path | Role |
| --- | --- |
| `desktop/main.js` | Electron shell. Starts the backend, embeds BOJ pages in-window, handles login/submit/judge status, solved.ac API |
| `desktop/inject.js` | Functions that run inside the embedded pages (read the DOM, fill the submit form, call the solved.ac API) |
| `src/boj_ide/sandbox.py` | PyPy isolated runs (Windows Job Object; BOJ commands and limits ×3+2s / ×2+128MB) |
| `src/boj_ide/history.py` | Study history in SQLite (`data/history.db`): submissions, study time, run counts, problem info |
| `src/boj_ide/server.py` | FastAPI: `/api/run`, `/api/judge`, `/api/history/*` |
| `src/boj_ide/static/` | UI: vertical tabs (home/rating, study history, problem tabs) |

## How BOJ is handled (visible embed)

BOJ returns an empty body to scripted requests (fetch/XHR), and its `robots.txt` disallows `/status` and `/submit`.
So this app does not scrape behind the scenes or poll:

- **Problem**: the actual BOJ problem page is shown in the left pane (only the header/footer are hidden with CSS). Examples and limits are read from that page's DOM.
- **Submit**: the BOJ submit page opens in the same window with the code and language (PyPy3) already filled in; **you click the submit button yourself**.
- **Judging status**: BOJ's judge status page, which updates itself in real time via Pusher, is shown in the panel, and the app reads the visible table to record the result.
- **Login**: done on BOJ's/solved.ac's own pages, inside the app. The password is never read or stored.
- **Site tabs**: the 백준 / solved.ac buttons in the sidebar open the site as-is in an internal tab (back/forward/refresh/address bar, Alt+←/→).
  Navigations to a problem page (`acmicpc.net/problem/N`, `solved.ac/ko/p/N`) are intercepted and opened as problem tabs instead.
  Links to other domains open in the default browser.

solved.ac uses the public API the site itself uses (`/api/v4/...`, v3 is gone).

## Rating calculation (solved.ac rules as of 2026-12)

AC rating = sum of the difficulty values of your top 100 solved problems (Bronze V=1 … Ruby I=30) + class bonus + ⌊250×(1−0.9975^solved count)⌉

"Rating on solve +N" = (if fewer than 100 problems: that problem's difficulty; otherwise max(0, difficulty − easiest difficulty in your top 100)) + increase in the solved-count bonus.
It uses `ratingProblemsHistogram` from `/api/v4/users/{handle}`.

## Known limitations

- PyPy 7.3.19 (Python 3.10.16) — BOJ uses 7.3.17 (3.10.14)
- Sandbox is light isolation (memory/process/time limits). Network and filesystem are not blocked
- Study time is measured only while a problem tab is active and you are typing or moving the mouse (idle after 3 minutes)
