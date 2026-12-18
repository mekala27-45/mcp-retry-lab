"""Local MCP stdio fixture. Only the demo starts this process."""

import json
import sqlite3
import sys
from pathlib import Path

from . import __version__
from .store import Bookings, KeyConflict

VERSION = "2025-06-18"
TOOL = {
    "name": "book_slot",
    "description": "Record a synthetic appointment in the disposable lab database.",
    "inputSchema": {
        "type": "object",
        "properties": {"key": {"type": "string"}, "slot": {"type": "string"}},
        "required": ["key", "slot"],
        "additionalProperties": False,
    },
}


def dispatch(store, message, state):
    if not isinstance(message, dict) or message.get("jsonrpc") != "2.0":
        return {
            "jsonrpc": "2.0",
            "id": None,
            "error": {"code": -32600, "message": "Invalid request"},
        }
    method = message.get("method")
    if "id" not in message:
        if method == "notifications/initialized" and state.get("negotiated"):
            state["ready"] = True
        return None

    def error(code, reason):
        return {
            "jsonrpc": "2.0",
            "id": message["id"],
            "error": {"code": code, "message": reason},
        }

    params = message.get("params", {})
    if not isinstance(params, dict):
        return error(-32602, "Expected object params")
    if method == "initialize":
        state.update(negotiated=True, ready=False)
        result = {
            "protocolVersion": VERSION,
            "serverInfo": {"name": "mcp-retry-lab", "version": __version__},
            "capabilities": {"tools": {}},
        }
    elif not state.get("ready"):
        return error(-32002, "Initialize before calling tools")
    elif method == "tools/list":
        result = {"tools": [TOOL]}
    elif method == "tools/call":
        args = params.get("arguments")
        if (
            params.get("name") != TOOL["name"]
            or not isinstance(args, dict)
            or set(args) != {"key", "slot"}
        ):
            return error(-32602, "Expected book_slot with key and slot")
        try:
            data = {"booking_id": store.book(args["key"], args["slot"])}
        except KeyConflict:
            data = {"code": "key_conflict"}
        except ValueError as exc:
            return error(-32602, str(exc))
        result = {
            "content": [{"type": "text", "text": json.dumps(data)}],
            "structuredContent": data,
            "isError": "code" in data,
        }
    else:
        return error(-32601, "Unknown method")
    return {"jsonrpc": "2.0", "id": message["id"], "result": result}


def serve(path, guarded):
    # Never open an existing database supplied as the fixture path.
    path.touch(exist_ok=False)
    store = Bookings(lambda: sqlite3.connect(path), guarded=guarded)
    state = {}
    for line in sys.stdin.buffer:
        try:
            message = json.loads(line)
        except (ValueError, UnicodeError):
            reply = {
                "jsonrpc": "2.0",
                "id": None,
                "error": {"code": -32700, "message": "Parse error"},
            }
        else:
            reply = dispatch(store, message, state)
        if reply is not None:
            print(json.dumps(reply), flush=True)


if __name__ == "__main__":
    import argparse

    parser = argparse.ArgumentParser()
    parser.add_argument("database", type=Path)
    parser.add_argument("mode", choices=["guarded", "unsafe"])
    args = parser.parse_args()
    serve(args.database, args.mode == "guarded")
