"""Use an independent MCP client to exercise both stdio server fixtures."""

import asyncio
import importlib.util
import sqlite3
import sys
import tempfile
import unittest
from contextlib import closing
from pathlib import Path

import mcp_retry_lab


@unittest.skipUnless(importlib.util.find_spec("mcp"), "Requires the MCP Python SDK")
class SDKTests(unittest.TestCase):
    def test_client_replays_the_same_booking(self):
        asyncio.run(self.probe())

    async def probe(self):
        from mcp import ClientSession, StdioServerParameters
        from mcp.client.stdio import stdio_client

        with tempfile.TemporaryDirectory() as folder:
            for mode in ("unsafe", "guarded"):
                db = str(Path(folder, mode + ".db"))
                params = StdioServerParameters(
                    command=sys.executable,
                    env={
                        "PYTHONPATH": str(
                            Path(mcp_retry_lab.__file__).resolve().parents[1]
                        )
                    },
                    args=["-m", "mcp_retry_lab.server", db, mode],
                )
                async with (
                    stdio_client(params) as (rx, tx),
                    ClientSession(rx, tx) as session,
                ):
                    await session.initialize()
                    tools = await session.list_tools()
                    self.assertEqual([t.name for t in tools.tools], ["book_slot"])
                    results = []
                    for slot in ["10:00", "10:00"] + (
                        ["11:00"] if mode == "guarded" else []
                    ):
                        reply = await session.call_tool(
                            "book_slot",
                            arguments={"key": "sdk-integration", "slot": slot},
                        )
                        results.append((reply.structuredContent, reply.isError))
                    with closing(sqlite3.connect(db)) as conn:
                        count = conn.execute(
                            "SELECT COUNT(*) FROM bookings"
                        ).fetchone()[0]
                    self.assertEqual(count, 1 if mode == "guarded" else 2)
                    self.assertEqual(results[0], ({"booking_id": "B001"}, False))
                    if mode == "guarded":
                        self.assertEqual(results[1], results[0])
                        self.assertEqual(results[2], ({"code": "key_conflict"}, True))
                    else:
                        self.assertEqual(results[1], ({"booking_id": "B002"}, False))
