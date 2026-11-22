#!/usr/bin/env python
"""Loopback-only local arena for two built-in generals-bots agents.

Run from the project root with the engine virtual environment:
  .\\third_party\\generals-bots\\.venv\\Scripts\\python.exe tools\\arena_local.py

The browser UI is served from web/. POST /api/match runs the supply-rules
modifier in tools/supply_engine.py; no arbitrary bot code or path is accepted.
"""
import os

os.environ.setdefault("JAX_PLATFORMS", "cpu")

import argparse
import json
import threading
import traceback
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit

import jax.numpy as jnp
import jax.random as jrandom
import numpy as np

from generals.agents import ExpanderAgent, HunterAgent
from generals.core import game
from generals.core.game import create_initial_state
from generals.core.grid import generate_grid

# ENG-003/ENG-004 integration: use the real supply-rule modifier.
# supply_step mirrors game.step; supply_masks provides authoritative connectivity.
if __package__:
    from . import submissions, supply_engine
else:
    import submissions, supply_engine

ROOT = Path(__file__).resolve().parents[1]
DEMO_PATH = ROOT / "artifacts" / "supply-demo.json"
MAP_SIZE = 15
MAX_TURNS = 600
MAX_REQUEST_BYTES = 16 * 1024
MAX_DEMO_BYTES = 50 * 1024 * 1024
MAX_SEED = 2**32 - 1

BOT_REGISTRY = {
    "hunter": {"name": "Hunter", "factory": HunterAgent},
    "expander": {"name": "Expander", "factory": ExpanderAgent},
}
# Agents are separate per seat but reused across serialized matches. Their act
# methods JIT with self as a static argument, so recreating them wastes compiles.
BOT_INSTANCES = [
    {bot_id: spec["factory"](id=spec["name"]) for bot_id, spec in BOT_REGISTRY.items()}
    for _ in range(2)
]
GEN_PARAMS = {
    "mountain_density_range": (0.18, 0.26),
    "num_castles_range": (9, 11),
    "min_generals_distance": 3,
    "max_generals_distance": None,
    "castle_val_range": (40, 51),
    "num_players": 2,
}
STATIC_FILES = {
    "/": ("web/index.html", "text/html; charset=utf-8"),
    "/index.html": ("web/index.html", "text/html; charset=utf-8"),
    "/web/index.html": ("web/index.html", "text/html; charset=utf-8"),
    "/style.css": ("web/style.css", "text/css; charset=utf-8"),
    "/web/style.css": ("web/style.css", "text/css; charset=utf-8"),
    "/app.js": ("web/app.js", "text/javascript; charset=utf-8"),
    "/web/app.js": ("web/app.js", "text/javascript; charset=utf-8"),
}
MATCH_LOCK = threading.Lock()


def make_frame(state, note: str | None = None, rules: str = "supply") -> dict:
    """Serialize one authoritative frame; standard has no supply highlighting."""
    armies = np.asarray(state.armies, dtype=int)
    ownership = np.asarray(state.ownership, dtype=bool)
    generals = np.asarray(state.generals, dtype=bool)
    castles = np.asarray(state.castles, dtype=bool)
    mountains = np.asarray(state.mountains, dtype=bool)
    supplied = (np.asarray(supply_engine.supply_masks(state), dtype=bool)
                if rules == "supply" else None)
    visible = np.asarray(game.get_visibility(state.ownership), dtype=bool)
    height, width = armies.shape
    cells = []
    for row in range(height):
        for col in range(width):
            if generals[row, col]:
                terrain = "general"
            elif castles[row, col]:
                terrain = "city"
            elif mountains[row, col]:
                terrain = "mountain"
            else:
                terrain = "plain"
            if ownership[0, row, col]:
                owner = 0
            elif ownership[1, row, col]:
                owner = 1
            else:
                owner = -1
            cell = {
                "terrain": terrain,
                "owner": owner,
                "army": int(armies[row, col]),
                "supplied": bool(owner >= 0 and (rules == "standard" or supplied[owner, row, col])),
                "visible": [bool(visible[0, row, col]), bool(visible[1, row, col])],
            }
            cells.append(cell)
    frame = {"turn": int(state.time), "cells": cells}
    if note:
        frame["note"] = note
    return frame


def simulate_match(blue: str, red: str, seed: int, max_turns: int = MAX_TURNS,
                   rules: str = "supply") -> dict:
    """Run a deterministic, bounded standard or supply match with built-in bots."""
    if rules not in ("standard", "supply"):
        raise ValueError("unknown rules")
    if blue not in BOT_REGISTRY or red not in BOT_REGISTRY:
        raise ValueError("unknown bot")
    if type(seed) is not int or not 0 <= seed <= MAX_SEED:
        raise ValueError("invalid seed")
    if not 1 <= max_turns <= MAX_TURNS:
        raise ValueError("invalid turn limit")

    key = jrandom.PRNGKey(seed)
    grid = generate_grid(key, grid_dims=(MAP_SIZE, MAP_SIZE), pad_to=MAP_SIZE, **GEN_PARAMS)
    state = create_initial_state(grid.astype(jnp.int32))
    agents = [BOT_INSTANCES[0][blue], BOT_INSTANCES[1][red]]
    for agent in agents:
        agent.reset()

    frames = [make_frame(state, rules=rules)]
    info = None
    for _ in range(max_turns):
        observations = [game.get_observation(state, player) for player in range(2)]
        key, blue_key, red_key = jrandom.split(key, 3)
        actions = jnp.stack([
            agents[0].act(observations[0], blue_key),
            agents[1].act(observations[1], red_key),
        ])
        if rules == "standard":
            state, info = game.step(state, actions)
        else:
            state, info = supply_engine.supply_step(state, actions)
        frames.append(make_frame(state, rules=rules))
        if bool(info.is_done):
            break

    turns = int(state.time)
    winner = int(info.winner)
    if winner == 0:
        result = f"蓝方 {BOT_REGISTRY[blue]['name']} 获胜：第 {turns} 回合占领红方主城"
    elif winner == 1:
        result = f"红方 {BOT_REGISTRY[red]['name']} 获胜：第 {turns} 回合占领蓝方主城"
    else:
        result = f"平局：达到 {max_turns} 回合上限"
    frames[-1]["note"] = result
    rules_name = "原版" if rules == "standard" else "断粮"
    return {
        "title": f"{rules_name} · {BOT_REGISTRY[blue]['name']} vs {BOT_REGISTRY[red]['name']} · 种子 {seed}",
        "width": MAP_SIZE,
        "height": MAP_SIZE,
        "rules": rules,
        "frames": frames,
        "result": result,
    }


def parse_match_request(raw: bytes) -> tuple[str, str, int]:
    if len(raw) > MAX_REQUEST_BYTES:
        raise RequestError(413, "请求体过大")
    try:
        data = json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, ValueError, RecursionError) as exc:
        raise RequestError(400, "请求必须是有效的 UTF-8 JSON") from exc
    if not isinstance(data, dict) or not {"blue", "red", "seed"} <= set(data) or not set(data) <= {"blue", "red", "seed", "rules"}:
        raise RequestError(400, "JSON 必须包含 blue、red、seed，另可选 rules")
    blue, red, seed = data["blue"], data["red"], data["seed"]
    rules = data.get("rules", "supply")
    if not isinstance(blue, str) or not isinstance(red, str):
        raise RequestError(400, "blue 和 red 必须是内置 bot id")
    if blue not in BOT_REGISTRY or red not in BOT_REGISTRY:
        raise RequestError(400, "只允许白名单内置 bot：hunter、expander")
    if type(seed) is not int or not 0 <= seed <= MAX_SEED:
        raise RequestError(400, f"seed 必须是 0 到 {MAX_SEED} 的整数")
    if rules not in ("standard", "supply"):
        raise RequestError(400, "rules 只能是 standard 或 supply")
    return blue, red, seed, rules


class RequestError(Exception):
    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status = status
        self.message = message


class ArenaHandler(BaseHTTPRequestHandler):
    server_version = "CricketArenaLocal/1"
    timeout = 15

    def has_loopback_host(self) -> bool:
        port = self.server.server_address[1]
        host = self.headers.get("Host", "").lower()
        allowed = {f"127.0.0.1:{port}", f"localhost:{port}"}
        if port == 80:
            allowed.update({"127.0.0.1", "localhost"})
        return host in allowed

    def has_same_origin_or_nonbrowser(self) -> bool:
        origin = self.headers.get("Origin")
        if origin is None:
            return True  # curl and other non-browser local clients
        port = self.server.server_address[1]
        allowed = {f"http://127.0.0.1:{port}", f"http://localhost:{port}"}
        return origin.lower().rstrip("/") in allowed

    def reject_untrusted_host(self) -> bool:
        if self.has_loopback_host():
            return False
        self.send_api_error(403, "Host 必须是 127.0.0.1 或 localhost")
        return True

    def send_bytes(self, status: int, body: bytes, content_type: str):
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        self.wfile.write(body)

    def send_json(self, status: int, data: dict):
        body = json.dumps(data, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        self.send_bytes(status, body, "application/json; charset=utf-8")

    def send_api_error(self, status: int, message: str):
        self.send_json(status, {"error": message})

    def do_GET(self):
        if self.reject_untrusted_host():
            return
        path = urlsplit(self.path).path
        # ENG-006: read-only league index/replay serving; all logic lives in
        # tools/league.py (serve_league). No JS upload or execution is exposed.
        if path in ("/api/league", "/api/league/replay"):
            from urllib.parse import parse_qs
            if __package__:
                from . import league
            else:
                import league
            resp = league.serve_league(path, parse_qs(urlsplit(self.path).query))
            if resp is not None:
                status, body, ctype = resp
                self.send_bytes(status, body, ctype)
                return
        if path == "/api/bots":
            self.send_json(200, {"bots": [
                {"id": bot_id, "name": spec["name"]}
                for bot_id, spec in BOT_REGISTRY.items()
            ]})
            return
        if path == "/api/demo":
            try:
                if DEMO_PATH.stat().st_size > MAX_DEMO_BYTES:
                    self.send_api_error(413, "演示文件过大")
                    return
                body = DEMO_PATH.read_bytes()
            except FileNotFoundError:
                self.send_api_error(404, "断粮演示尚未生成")
                return
            self.send_bytes(200, body, "application/json; charset=utf-8")
            return
        if path in ("/starter.zip", "/starter-standard.zip"):
            try:
                body = (ROOT / path.lstrip("/")).read_bytes()
            except FileNotFoundError:
                self.send_api_error(404, "参赛工作区尚未打包")
                return
            self.send_bytes(200, body, "application/zip")
            return
        static = STATIC_FILES.get(path)
        if static is None:
            self.send_api_error(404, "未找到")
            return
        relative, content_type = static
        try:
            body = (ROOT / relative).read_bytes()
        except FileNotFoundError:
            self.send_api_error(404, "页面文件尚未生成")
            return
        self.send_bytes(200, body, content_type)

    def do_POST(self):
        if self.reject_untrusted_host():
            return
        if not self.has_same_origin_or_nonbrowser():
            self.send_api_error(403, "Origin 必须与本地页面同源")
            return
        path = urlsplit(self.path).path
        if path not in ("/api/match", "/api/submissions"):
            self.send_api_error(404, "未找到")
            return
        content_type = self.headers.get("Content-Type", "").split(";", 1)[0].strip().lower()
        if content_type != "application/json":
            self.send_api_error(415, "Content-Type 必须是 application/json")
            return
        try:
            length = int(self.headers.get("Content-Length", ""))
        except ValueError:
            length = -1
        if length < 0:
            self.send_api_error(411, "需要有效的 Content-Length")
            return
        request_limit = (submissions.MAX_SUBMISSION_REQUEST_BYTES
                         if path == "/api/submissions" else MAX_REQUEST_BYTES)
        if length > request_limit:
            self.send_api_error(413, "请求体过大")
            return
        try:
            raw = self.rfile.read(length)
        except TimeoutError:
            self.send_api_error(408, "读取请求超时")
            return
        if path == "/api/submissions":
            try:
                store = submissions.SubmissionStore(os.environ.get(
                    "ARENA_INBOX_DIR", submissions.DEFAULT_INBOX))
                submission_id, _ = store.accept(raw, self.headers.get("Authorization", ""))
            except submissions.SubmissionError as exc:
                self.send_api_error(exc.status, exc.message)
                return
            except Exception:
                traceback.print_exc()
                self.send_api_error(500, "投稿保存失败，邀请尚未消费，可重试")
                return
            self.send_json(200, {"id": submission_id})
            return
        try:
            blue, red, seed, rules = parse_match_request(raw)
        except RequestError as exc:
            self.send_api_error(exc.status, exc.message)
            return
        if not MATCH_LOCK.acquire(blocking=False):
            self.send_api_error(409, "已有对局正在计算，请稍后重试")
            return
        try:
            result = simulate_match(blue, red, seed, rules=rules)
        except Exception:
            traceback.print_exc()
            self.send_api_error(500, "本地对局计算失败")
            return
        finally:
            MATCH_LOCK.release()
        self.send_json(200, result)

    def log_message(self, fmt, *args):
        print(f"{self.address_string()} - {fmt % args}")


class LocalArenaServer(ThreadingHTTPServer):
    """Bound connection threads as well as match work; idle clients time out."""
    request_queue_size = 16

    def __init__(self, *args):
        self.connection_slots = threading.BoundedSemaphore(8)
        super().__init__(*args)

    def process_request(self, request, client_address):
        if not self.connection_slots.acquire(blocking=False):
            request.close()
            return
        try:
            super().process_request(request, client_address)
        except Exception:
            self.connection_slots.release()
            raise

    def process_request_thread(self, request, client_address):
        try:
            super().process_request_thread(request, client_address)
        finally:
            self.connection_slots.release()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=8000, help="loopback port (default: 8000; 0=random)")
    args = parser.parse_args()
    if not 0 <= args.port <= 65535:
        parser.error("--port 必须在 0 到 65535 之间")
    server = LocalArenaServer(("127.0.0.1", args.port), ArenaHandler)
    host, port = server.server_address
    print(f"蛐蛐场本地服务（仅 loopback，断粮，上限 {MAX_TURNS} 回合）：http://{host}:{port}")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
