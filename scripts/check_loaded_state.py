"""发布 / 重载后的「加载态一致性」检查。

背景：改完磁盘上的 .py 不等于运行中的进程已经加载它。`gallery_app/component.py`
就出现过「源文件比 .pyc 新 4 小时、接口仍返回旧字段」的情况，而所有人都在看磁盘。

用法：
    # 只查字节码是否新鲜（不需要服务）
    python scripts/check_loaded_state.py --plugin-dir "<实例>/core/data/plugins/astrbot_plugin_nai_image"

    # 附加一次真实接口断言（需要能自签 JWT 的实例）
    python scripts/check_loaded_state.py --plugin-dir ... \
        --base-url http://127.0.0.1:<port> --jwt-secret-file "<实例>/core/data/cmd_config.json"

关于密钥：`--jwt-secret-file` 指向宿主的 `cmd_config.json`，脚本只从中读出
`dashboard.jwt_secret` 用于**本地自签**一次临时 token（断言接口字段），既不打印也不落盘。

退出码：0 全部新鲜；1 有陈旧或不一致。
"""

from __future__ import annotations

import argparse
import json
import sys
import time
from pathlib import Path

SKIP_DIRS = {"__pycache__", "tests", "skills", "skill_variants", "scripts", "data", ".git"}


def iter_modules(plugin_dir: Path):
    for path in plugin_dir.rglob("*.py"):
        parts = set(path.parts)
        if parts & SKIP_DIRS:
            continue
        yield path


def check_bytecode(plugin_dir: Path) -> list[dict]:
    rows = []
    for src in iter_modules(plugin_dir):
        cache = src.parent / "__pycache__"
        pyc = None
        if cache.is_dir():
            for cand in cache.glob(f"{src.stem}.*.pyc"):
                pyc = cand
                break
        src_mtime = src.stat().st_mtime
        pyc_mtime = pyc.stat().st_mtime if pyc else None
        rows.append(
            {
                "file": str(src.relative_to(plugin_dir)),
                "src_mtime": time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(src_mtime)),
                "pyc_mtime": (
                    time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(pyc_mtime))
                    if pyc_mtime
                    else "(无 .pyc)"
                ),
                "stale": bool(pyc_mtime is None or src_mtime > pyc_mtime + 0.5),
            }
        )
    return rows


def check_endpoint(base_url: str, secret_path: Path, route: str, field: str) -> dict:
    """带 JWT 调一次接口，断言新字段存在。"""
    try:
        import urllib.request

        import jwt  # type: ignore
    except Exception as exc:  # noqa: BLE001
        return {"route": route, "ok": None, "detail": f"缺少依赖：{exc!r}"}

    cfg = json.loads(secret_path.read_text(encoding="utf-8-sig"))
    secret = (cfg.get("dashboard") or {}).get("jwt_secret")
    if not secret:
        return {"route": route, "ok": None, "detail": "cmd_config.json 里没有 dashboard.jwt_secret"}
    token = jwt.encode(
        {"username": (cfg.get("dashboard") or {}).get("username", "admin"), "exp": int(time.time()) + 600},
        secret,
        algorithm="HS256",
    )
    req = urllib.request.Request(
        f"{base_url.rstrip('/')}{route}", headers={"Authorization": f"Bearer {token}"}
    )
    try:
        with urllib.request.urlopen(req, timeout=15) as resp:  # noqa: S310 - 本机地址
            payload = json.loads(resp.read().decode("utf-8"))
    except Exception as exc:  # noqa: BLE001
        return {"route": route, "ok": False, "detail": f"请求失败：{exc!r}"}
    data = payload.get("data") if isinstance(payload, dict) else None
    found = isinstance(data, dict) and field in data
    return {"route": route, "ok": found, "detail": f"data.{field} {'存在' if found else '缺失'}"}


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description="检查插件改动的加载态与接口字段")
    parser.add_argument("--plugin-dir", required=True, help="实例里插件目录（含 main.py）")
    parser.add_argument("--base-url", default="", help="可选：如 http://127.0.0.1:65535")
    parser.add_argument("--jwt-secret-file", default="", help="可选：实例的 cmd_config.json")
    parser.add_argument("--route", default="/api/plug/astrbot_plugin_nai_image/test_panel/config")
    parser.add_argument("--field", default="image_gen_key")
    args = parser.parse_args(argv)

    plugin_dir = Path(args.plugin_dir).expanduser().resolve()
    if not (plugin_dir / "main.py").is_file():
        print(f"[x] 不是插件目录：{plugin_dir}")
        return 1

    rows = check_bytecode(plugin_dir)
    stale = [r for r in rows if r["stale"]]
    print(f"模块 {len(rows)} 个，陈旧 {len(stale)} 个")
    for r in rows:
        if r["stale"]:
            print(f"  [陈旧] {r['file']}  src={r['src_mtime']}  pyc={r['pyc_mtime']}")

    ok = not stale
    if args.base_url and args.jwt_secret_file:
        res = check_endpoint(args.base_url, Path(args.jwt_secret_file), args.route, args.field)
        print(f"接口 {res['route']} -> {res['detail']}")
        if res["ok"] is False:
            ok = False
    elif args.base_url or args.jwt_secret_file:
        print("[!] --base-url 与 --jwt-secret-file 需要同时给出，接口断言已跳过")

    print("结论：" + ("全部新鲜" if ok else "存在未加载的改动，请重载插件"))
    return 0 if ok else 1


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
