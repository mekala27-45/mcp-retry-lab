"""Run only against a disposable test database in a fresh, isolated schema."""

import os
import unittest
from uuid import uuid4

from test_retry import BookingContract

from mcp_retry_lab.store import Bookings

DSN = os.getenv("MCP_RETRY_LAB_TEST_DSN")


@unittest.skipUnless(DSN, "Requires a PostgreSQL test database")
class PostgresTests(BookingContract, unittest.TestCase):
    def setUp(self):
        import psycopg
        from psycopg import sql

        schema = "retry_test_" + uuid4().hex
        connection = psycopg.connect(DSN, autocommit=True)
        self.addCleanup(connection.close)
        name = sql.Identifier(schema)
        connection.execute(sql.SQL("CREATE SCHEMA {}").format(name))
        self.addCleanup(
            connection.execute, sql.SQL("DROP SCHEMA {} CASCADE").format(name)
        )
        self.store = Bookings(
            lambda: psycopg.connect(DSN, options=f"-c search_path={schema}"),
            postgres=True,
        )
