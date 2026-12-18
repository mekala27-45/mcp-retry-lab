import json
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from threading import Barrier
from unittest.mock import Mock

from mcp_retry_lab import check_retry
from mcp_retry_lab.server import dispatch
from mcp_retry_lab.store import Bookings, KeyConflict


class ProbeTests(unittest.TestCase):
    def measure(self, counts, responses):
        return check_retry(
            Mock(side_effect=responses),
            Mock(side_effect=counts),
            key="intent",
            slot="10:00",
        )

    def test_same_id_and_one_committed_row(self):
        self.assertTrue(self.measure([0, 1, 1], ["a", "a"]).passed)

    def test_success_without_a_write_fails(self):
        self.assertFalse(self.measure([0, 0, 0], ["a", "a"]).passed)

    def test_delayed_first_write_does_not_qualify(self):
        self.assertFalse(self.measure([0, 0, 1], ["a", "a"]).passed)

    def test_stable_id_hiding_duplicate_writes(self):
        self.assertFalse(self.measure([0, 1, 2], ["a", "a"]).passed)

    def test_one_row_but_changed_id(self):
        self.assertFalse(self.measure([0, 1, 1], ["a", "b"]).passed)

    def test_invalid_count_or_preexisting_row_stops_before_call(self):
        for prior in [1, -1, True, "0"]:
            with self.subTest(prior=prior), self.assertRaises(ValueError):
                self.measure([prior], [])

    def test_blank_id(self):
        with self.assertRaises(ValueError):
            self.measure([0], [" "])

    def test_do_not_retry_unknown_exceptions(self):
        with self.assertRaises(TimeoutError):
            self.measure([0], [TimeoutError("did not commit")])


class BookingContract:
    def test_same_key_across_connections(self):
        key = "予約-99"
        first = self.store.book(key, "10:00")
        self.assertEqual(self.store.book(key, "10:00"), first)
        self.assertEqual(self.store.count(key), 1)

    def test_changed_payload_cannot_replace_original(self):
        first = self.store.book("a", "10:00")
        with self.assertRaises(KeyConflict):
            self.store.book("a", "11:00")
        self.assertEqual(self.store.book("a", "10:00"), first)
        self.assertEqual(self.store.count("a"), 1)

    def test_separate_intents_do_not_collapse(self):
        self.assertNotEqual(
            self.store.book("a", "10:00"), self.store.book("b", "10:00")
        )

    def test_other_requests_do_not_inflate_the_measurement(self):
        self.store.book("other", "09:00")
        result = check_retry(
            self.store.book, lambda: self.store.count("new"), key="new", slot="10:00"
        )
        self.assertTrue(result.passed)

    def test_invalid_inputs(self):
        for bad in ["", "   ", None, 0]:
            with self.assertRaises(ValueError):
                self.store.book(bad, "10:00")
            with self.assertRaises(ValueError):
                self.store.book("a", bad)
        self.assertEqual(self.store.count("a"), 0)

    def test_racing_inserts(self):
        start = Barrier(6, timeout=10)

        def reserve(_):
            start.wait()
            return self.store.book("race", "10:00")

        with ThreadPoolExecutor(max_workers=6) as workers:
            ids = list(workers.map(reserve, range(6)))
        self.assertEqual(len(set(ids)), 1)
        self.assertEqual(self.store.count("race"), 1)


class SQLiteTests(BookingContract, unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.store = Bookings(
            lambda: sqlite3.connect(Path(temp.name) / "fixture.db", timeout=10)
        )

    def test_session_requires_initialization(self):
        message = {"id": 3, "jsonrpc": "2.0", "method": "tools/list"}
        self.assertIn("error", dispatch(self.store, message, {}))

    def test_invalid_tool_args_make_no_changes(self):
        message = {
            "id": 3,
            "jsonrpc": "2.0",
            "method": "tools/call",
            "params": {"name": "book_slot", "arguments": {"key": "a"}},
        }
        self.assertIn("error", dispatch(self.store, message, {"ready": True}))
        self.assertEqual(self.store.count("a"), 0)

    def test_demo(self):
        proc = subprocess.run(
            [sys.executable, "-m", "mcp_retry_lab", "demo", "--json"],
            capture_output=True,
            text=True,
            check=True,
            timeout=30,
        )
        result = json.loads(proc.stdout)
        self.assertEqual(result["attempt_ids"], [2, 3])
        self.assertEqual([r["id"] for r in result["baseline"]], ["B001", "B002"])
        self.assertEqual(result["guarded"], [{"id": "B001", "slot": "10:00"}])
        self.assertIn("rejected", result["conflict"])
        self.assertTrue(result["reports"]["guarded"]["passed"])
        self.assertFalse(result["reports"]["baseline"]["passed"])
