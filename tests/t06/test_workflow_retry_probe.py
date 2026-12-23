"""Exercise the read-only local Miniflare retry-journal diagnostic."""
from contextlib import closing
import importlib.util
import sqlite3
import tempfile
import time
import unittest
from pathlib import Path

MODULE = Path(__file__).with_name("workflow-retry-probe.py")
spec = importlib.util.spec_from_file_location("workflow_retry_probe", MODULE)
probe = importlib.util.module_from_spec(spec)
spec.loader.exec_module(probe)


class RetryJournalTest(unittest.TestCase):
    def setUp(self):
        self.scratch = tempfile.TemporaryDirectory(prefix="tenjin-retry-probe-")
        directory = Path(self.scratch.name) / "workflows" / "fixture"
        directory.mkdir(parents=True)
        self.path = directory / "state.sqlite"
        with closing(sqlite3.connect(self.path)) as db, db:
            db.executescript(
                """
                CREATE TABLE states(event INTEGER, target TEXT, metadata TEXT, groupKey TEXT);
                CREATE TABLE priority_queue(
                    id INTEGER PRIMARY KEY, target_timestamp INTEGER, entryType INTEGER,
                    hash TEXT, action INTEGER
                );
                """
            )

    def tearDown(self):
        self.scratch.cleanup()

    def seed(self, *, target="export-page-1-1", attempt=1, delay=10000, due=True):
        timestamp = time.time_ns() // 1_000_000 + (-60000 if due else 60000)
        with closing(sqlite3.connect(self.path)) as db, db:
            db.execute(
                "INSERT INTO states VALUES (12, ?, json_object('attempt', ?, 'retryDelayMs', ?), 'group')",
                (target, attempt, delay),
            )
            db.execute(
                "INSERT INTO states VALUES (10, ?, json_object('attempt', ?), 'group')",
                (target, attempt),
            )
            db.execute(
                "INSERT INTO priority_queue (target_timestamp, entryType, hash, action) VALUES (?, 0, ?, 1)",
                (timestamp, f"group-{attempt}"),
            )

    def test_due_pending_retry_is_observed(self):
        self.seed()
        self.assertEqual(
            probe.snapshot(self.scratch.name),
            {"attempts": 1, "successes": 0, "pending": True, "due": True},
        )

    def test_timing_distinguishes_due_from_a_removed_wakeup(self):
        self.seed()
        first = probe.snapshot(self.scratch.name, timing=True)
        self.assertGreaterEqual(first["overdueMs"], 60000)
        self.assertTrue(first["pending"])
        with closing(sqlite3.connect(self.path)) as db, db:
            db.execute("INSERT INTO priority_queue VALUES (2, 0, 0, 'group-1', 0)")
        removed = probe.snapshot(self.scratch.name, timing=True)
        self.assertEqual(removed["deadlineMs"], first["deadlineMs"])
        self.assertTrue(removed["due"])
        self.assertFalse(removed["pending"])

    def test_future_retry_and_committed_removal(self):
        self.seed(due=False)
        self.assertEqual(probe.snapshot(self.scratch.name)["due"], False)
        with closing(sqlite3.connect(self.path)) as db, db:
            db.execute(
                "INSERT INTO priority_queue (target_timestamp, entryType, hash, action) VALUES (0, 0, 'group-1', 0)"
            )
        self.assertEqual(probe.snapshot(self.scratch.name)["pending"], False)

    def test_other_step_and_attempt_do_not_qualify(self):
        self.seed(target="finalize-export")
        self.assertIsNone(probe.snapshot(self.scratch.name))
        with closing(sqlite3.connect(self.path)) as db, db:
            db.execute("DELETE FROM states")
            db.execute("DELETE FROM priority_queue")
        self.seed(attempt=2)
        self.assertIsNone(probe.snapshot(self.scratch.name))

    def test_later_attempt_cannot_supply_the_first_retry_delay(self):
        self.seed(delay=1000)
        self.seed(attempt=2, delay=10000)
        self.assertIsNone(probe.snapshot(self.scratch.name))

    def test_another_entry_type_cannot_remove_retry(self):
        self.seed()
        with closing(sqlite3.connect(self.path)) as db, db:
            db.execute(
                "INSERT INTO priority_queue (target_timestamp, entryType, hash, action) VALUES (0, 1, 'group-1', 0)"
            )
        self.assertTrue(probe.snapshot(self.scratch.name)["pending"])


if __name__ == "__main__":
    unittest.main()
