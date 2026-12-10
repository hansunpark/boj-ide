def main() -> None:
    import argparse

    import uvicorn

    ap = argparse.ArgumentParser(prog="boj-ide")
    ap.add_argument("--port", type=int, default=8530)
    ap.add_argument("--reload", action="store_true")
    a = ap.parse_args()
    # 로컬 전용: 코드 실행 서버이므로 절대 0.0.0.0 으로 열지 않는다
    uvicorn.run("boj_ide.server:app", host="127.0.0.1", port=a.port, reload=a.reload)
