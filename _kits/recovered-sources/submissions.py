#!/usr/bin/env python
"""ENG-007: persistent one-use invitations and trusted-host submission inbox.

Stdlib-only CLI. Invited JavaScript is stored as data and is never imported,
evaluated, or executed here. Tokens are printed only when an invitation is
created, stored as SHA-256 hashes, and accepted only in Authorization headers.

Commands (from project root, using any Python 3.11+):
  python tools/submissions.py invite --port 8000 --rules standard
  python tools/submissions.py invite --port 8000 --rules supply
  python tools/submissions.py list
  python tools/submissions.py show SUBMISSION_ID
"""
import argparse
import hashlib
import json
import secrets
import shutil
import sqlite3
import sys
from contextlib import closing
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DEFAULT_INBOX = ROOT / "artifacts" / "submissions"
MAX_SOURCE_BYTES = 65536
MAX_SUBMISSION_REQUEST_BYTES = MAX_SOURCE_BYTES * 6 + 16384


class SubmissionError(Exception):
    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status = status
        self.message = message


def now_utc() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def token_hash(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


class SubmissionStore:
    def __init__(self, inbox=DEFAULT_INBOX):
        self.inbox = Path(inbox).resolve()
        self.db_path = self.inbox / "submissions.sqlite3"
        self.inbox.mkdir(parents=True, exist_ok=True)
        with closing(self.connect()) as db:
            db.execute("PRAGMA journal_mode=WAL")
            db.executescript("""                CREATE TABLE IF NOT EXISTS invites (
                    token_hash TEXT PRIMARY KEY,
                    created_at TEXT NOT NULL,
                    used_by TEXT,
                    used_at TEXT,
                    rules TEXT NOT NULL DEFAULT 'supply'
                );
                CREATE TABLE IF NOT EXISTS submissions (
                    id TEXT PRIMARY KEY,
                    name TEXT NOT NULL,
                    source_path TEXT NOT NULL,
                    sha256 TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    rules TEXT NOT NULL DEFAULT 'supply'
                );
            """)
            for table in ("invites", "submissions"):
                columns = {row[1] for row in db.execute(f"PRAGMA table_info({table})")}
                if "rules" not in columns:
                    db.execute(f"ALTER TABLE {table} ADD COLUMN rules TEXT NOT NULL DEFAULT 'supply'")
            db.commit()

    def connect(self):
        db = sqlite3.connect(self.db_path, timeout=5)
        db.row_factory = sqlite3.Row
        return db

    def create_invite(self, rules: str = "supply") -> str:
        if rules not in ("standard", "supply"):
            raise ValueError("rules 必须是 standard 或 supply")
        token = secrets.token_urlsafe(32)
        with closing(self.connect()) as db:
            with db:
                db.execute("INSERT INTO invites(token_hash, created_at, rules) VALUES (?, ?, ?)",
                           (token_hash(token), now_utc(), rules))
        return token

    def accept(self, raw: bytes, authorization: str) -> tuple[str, Path]:
        scheme, separator, token = authorization.partition(" ")
        if not separator or scheme.lower() != "bearer" or not token or token.strip() != token:
            raise SubmissionError(401, "缺少有效的 Bearer 邀请令牌")
        try:
            data = json.loads(raw.decode("utf-8"))
        except (UnicodeDecodeError, ValueError, RecursionError) as exc:
            raise SubmissionError(400, "投稿必须是有效的 UTF-8 JSON") from exc
        if not isinstance(data, dict) or not {"name", "source"} <= set(data) or not set(data) <= {"name", "source", "rules"}:
            raise SubmissionError(400, "JSON 必须包含 name、source，另可选 rules")
        name, source = data["name"], data["source"]
        submitted_rules = data.get("rules", "supply")  # legacy links were supply-only
        if submitted_rules not in ("standard", "supply"):
            raise SubmissionError(400, "rules 只能是 standard 或 supply")
        if not isinstance(name, str):
            raise SubmissionError(400, "选手名必须是字符串")
        if not 1 <= len(name) <= 64 or not name.strip():
            raise SubmissionError(400, "选手名需为 1–64 个字符且不能全为空白")
        if not isinstance(source, str):
            raise SubmissionError(400, "source 必须是 JavaScript 字符串")
        try:
            source_bytes = source.encode("utf-8")
        except UnicodeEncodeError as exc:
            raise SubmissionError(400, "source 必须是有效 UTF-8 文本") from exc
        if not source_bytes:
            raise SubmissionError(400, "source 不能为空")
        if len(source_bytes) > MAX_SOURCE_BYTES:
            raise SubmissionError(413, "source 不能超过 65536 字节 UTF-8")

        digest = token_hash(token)
        db = self.connect()
        target = None
        created_dir = None
        try:
            db.execute("BEGIN IMMEDIATE")
            invite = db.execute("SELECT used_by, rules FROM invites WHERE token_hash = ?",
                                (digest,)).fetchone()
            if invite is None:
                raise SubmissionError(403, "邀请令牌无效")
            if invite["used_by"] is not None:
                raise SubmissionError(410, "邀请已使用，不能重复投稿")
            if submitted_rules != invite["rules"]:
                raise SubmissionError(400, "投稿 rules 与邀请绑定的阶段不符")

            submission_id = secrets.token_hex(16)
            relative = Path("received") / submission_id / "bot.js"
            target = self.inbox / relative
            new_dir = target.parent
            new_dir.mkdir(parents=True, exist_ok=False)
            created_dir = new_dir
            with target.open("xb") as output:
                output.write(source_bytes)
                output.flush()
            created = now_utc()
            db.execute(
                "INSERT INTO submissions(id, name, source_path, sha256, created_at, rules) VALUES (?, ?, ?, ?, ?, ?)",
                (submission_id, name, relative.as_posix(), hashlib.sha256(source_bytes).hexdigest(), created, submitted_rules),
            )
            changed = db.execute(
                "UPDATE invites SET used_by = ?, used_at = ? WHERE token_hash = ? AND used_by IS NULL",
                (submission_id, created, digest),
            )
            if changed.rowcount != 1:
                raise SubmissionError(409, "邀请状态冲突，请重试")
            db.commit()
            return submission_id, target
        except Exception:
            db.rollback()
            if created_dir is not None:
                shutil.rmtree(created_dir, ignore_errors=True)
            raise
        finally:
            db.close()

    def list_submissions(self):
        with closing(self.connect()) as db:
            return db.execute(
                "SELECT id, name, source_path, sha256, created_at, rules FROM submissions ORDER BY created_at, id"
            ).fetchall()

    def get_submission(self, submission_id: str):
        with closing(self.connect()) as db:
            row = db.execute(
                "SELECT id, name, source_path, sha256, created_at, rules FROM submissions WHERE id = ?",
                (submission_id,),
            ).fetchone()
        if row is None:
            raise SubmissionError(404, "投稿编号不存在")
        path = self.inbox / row["source_path"]
        return row, path, path.read_bytes()


def main():
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    if hasattr(sys.stderr, "reconfigure"):
        sys.stderr.reconfigure(encoding="utf-8")
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--inbox", type=Path, default=DEFAULT_INBOX,
                        help="本机收件目录（默认 artifacts/submissions）")
    commands = parser.add_subparsers(dest="command", required=True)
    invite = commands.add_parser("invite", help="生成一次性邀请链接（只显示一次令牌）")
    invite.add_argument("--port", type=int, default=8000)
    invite.add_argument("--rules", choices=("standard", "supply"), default="supply",
                        help="绑定第一轮原版或第二轮断粮（默认 supply，兼容旧流程）")
    commands.add_parser("list", help="列出选手名、投稿编号和本机文件路径")
    show = commands.add_parser("show", help="查看一份投稿及 bot.js 内容")
    show.add_argument("id")
    show.add_argument("--source-only", action="store_true", help="stdout 只写原始 bot.js 字节")
    args = parser.parse_args()
    if args.command == "invite" and not 1 <= args.port <= 65535:
        parser.error("--port 必须在 1 到 65535 之间")

    store = SubmissionStore(args.inbox)
    try:
        if args.command == "invite":
            token = store.create_invite(args.rules)
            print(f"http://127.0.0.1:{args.port}/#invite={token}&rules={args.rules}")
        elif args.command == "list":
            rows = store.list_submissions()
            if not rows:
                print("尚无投稿")
            for row in rows:
                print(f"{row['id']} | {row['name']} | {row['rules']} | {store.inbox / row['source_path']} | {row['created_at']}")
        else:
            row, path, source = store.get_submission(args.id)
            if args.source_only:
                sys.stdout.buffer.write(source)
                sys.stdout.buffer.flush()
            else:
                print(f"选手：{row['name']}\n投稿：{row['id']}\n规则：{row['rules']}\n路径：{path}\nSHA-256：{row['sha256']}\n----- bot.js -----")
                sys.stdout.flush()
                sys.stdout.buffer.write(source)
                if not source.endswith(b"\n"):
                    sys.stdout.buffer.write(b"\n")
                sys.stdout.buffer.flush()
    except (SubmissionError, OSError, sqlite3.Error) as exc:
        parser.exit(1, f"操作失败：{exc}\n")


if __name__ == "__main__":
    main()
