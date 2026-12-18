"""Run a separate stdio server for each policy and inspect the database independently."""

import argparse
import json
import sqlite3
import subprocess
import sys
from contextlib import closing
from dataclasses import asdict
from pathlib import Path
from tempfile import TemporaryDirectory

from . import __version__, check_retry
from .server import VERSION

KEY = "trip-42"
SLOT = "10:00"
OTHER = "11:00"


class Client:
    def __init__(self, process):
        self.process = process
        self.request_id = -1

    def send(self, method, params, *, notify=False):
        request = {"jsonrpc": "2.0", "method": method, "params": params}
        if not notify:
            self.request_id += 1
            request["id"] = self.request_id
        print(json.dumps(request), file=self.process.stdin, flush=True)
        if notify:
            return None
        reply = json.loads(self.process.stdout.readline())
        if reply.get("id") != self.request_id or reply.get("jsonrpc") != "2.0":
            raise RuntimeError("Unexpected JSON-RPC response")
        if "error" in reply:
            raise RuntimeError(reply["error"])
        return reply["result"]

    def initialize(self):
        result = self.send(
            "initialize",
            {
                "protocolVersion": VERSION,
                "clientInfo": {"name": "retry-probe", "version": __version__},
                "capabilities": {},
            },
        )
        if result["protocolVersion"] != VERSION:
            raise RuntimeError("Unsupported MCP protocol version")
        self.send("notifications/initialized", {}, notify=True)
        tools = self.send("tools/list", {})["tools"]
        if [tool["name"] for tool in tools] != ["book_slot"]:
            raise RuntimeError("Unexpected tool list")

    def call(self, key, slot):
        return self.send(
            "tools/call", {"name": "book_slot", "arguments": {"key": key, "slot": slot}}
        )


def trial(directory, mode):
    path = Path(directory) / (mode + ".db")
    command = [sys.executable, "-m", "mcp_retry_lab.server", str(path), mode]
    with subprocess.Popen(
        command,
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        text=True,
        encoding="utf-8",
    ) as child:
        client = Client(child)
        ids = []

        def invoke(key, slot):
            # This observer sees the response. It withholds it from the
            # retry path, which receives only the original key and slot.
            result = client.call(key, slot)
            ids.append(client.request_id)
            if result["isError"]:
                raise RuntimeError(result["structuredContent"])
            return result["structuredContent"]["booking_id"]

        def count():
            with closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True)) as db:
                return db.execute(
                    "SELECT COUNT(*) FROM bookings WHERE request_key = ?", (KEY,)
                ).fetchone()[0]

        client.initialize()
        report = check_retry(invoke, count, key=KEY, slot=SLOT)
        report = {**asdict(report), "passed": report.passed, "rpc_ids": ids}

        def rows():
            with closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True)) as db:
                return [
                    {"id": f"B{n:03d}", "slot": slot}
                    for n, slot in db.execute(
                        "SELECT id, slot FROM bookings ORDER BY id"
                    )
                ]

        saved = rows()
        conflict = None
        if mode == "guarded":
            result = client.call(KEY, OTHER)
            code = result["structuredContent"].get("code")
            if not result["isError"] or code != "key_conflict" or rows() != saved:
                raise RuntimeError(
                    "Changed payload must fail without changing the ledger"
                )
            conflict = "Same key, different slot. The request for 11:00 was rejected."
    if child.returncode:
        raise RuntimeError(f"Fixture server exited with status {child.returncode}")
    return report, conflict, saved


def demo():
    with TemporaryDirectory(prefix="mcp-retry-lab-") as directory:
        unsafe, _, baseline = trial(directory, "unsafe")
        guarded, conflict, rows = trial(directory, "guarded")
        return {
            "version": __version__,
            "transport": "stdio",
            "database": "SQLite",
            "key": KEY,
            "slot": SLOT,
            "baseline": baseline,
            "guarded": rows,
            "conflict": conflict,
            "attempt_ids": guarded["rpc_ids"],
            "reports": {"baseline": unsafe, "guarded": guarded},
        }


def main():
    parser = argparse.ArgumentParser(prog="mcp-retry-lab")
    parser.add_argument("--version", action="version", version=__version__)
    parser.add_argument("command", choices=["demo"])
    parser.add_argument("--json", action="store_true", help="Print the complete report")
    args = parser.parse_args()
    report = demo()
    unsafe, guarded, conflict = (
        report["reports"]["baseline"],
        report["reports"]["guarded"],
        report["conflict"],
    )
    if args.json:
        print(json.dumps(report, indent=2))
    else:
        print(f"Booking {SLOT} with key {KEY}. First reply withheld after commit.")
        for mode in ("baseline", "guarded"):
            result = report["reports"][mode]
            print(
                f"{mode:8} {result['first_id']} -> {result['retry_id']}  "
                f"committed rows: {0} -> {result['first_writes']} -> {result['total_writes']}"
            )
        print(conflict)
    ok = (
        not unsafe["passed"]
        and unsafe["total_writes"] == 2
        and guarded["passed"]
        and bool(conflict)
    )
    return 0 if ok else 1
