"""Read only the pinned fixture's attempt counts and pending retry state."""
import glob
import json
from pathlib import Path
import sqlite3
import sys
import time


def snapshot(root, *, timing=False):
    # Miniflare 5.20261129.0-beta writes an append-only add/remove journal.
    # A historical enqueue alone is not proof that the retry is still pending.
    for path in glob.glob(root + "/workflows/*/*.sqlite"):
        try:
            connection = sqlite3.connect(Path(path).as_uri() + "?mode=ro", uri=True)
            try:
                connection.execute("BEGIN")
                # Match exactly the failed attempt. A later finalization retry
                # or another step must not be mistaken for the interrupted page.
                retry = connection.execute(
                    "SELECT q.target_timestamp, EXISTS (SELECT 1 FROM priority_queue d "
                    "WHERE d.entryType=0 AND d.hash=q.hash AND d.action=0 AND d.id>q.id) "
                    "FROM priority_queue q JOIN states s "
                    "ON q.hash=s.groupKey || '-' || json_extract(s.metadata,'$.attempt') "
                    "WHERE q.entryType=0 AND q.action=1 AND s.event=12 "
                    "AND s.target='export-page-1-1' AND json_extract(s.metadata,'$.attempt')=1 "
                    "AND json_extract(s.metadata,'$.retryDelayMs')=10000 "
                    "ORDER BY q.id LIMIT 1"
                ).fetchone()
                if retry is None:
                    continue
                attempts, successes = connection.execute(
                    "SELECT count(*) FILTER (WHERE event=10), count(*) FILTER (WHERE event=11) "
                    "FROM states WHERE target='export-page-1-1'"
                ).fetchone()
                observed_ms = time.time_ns() // 1_000_000
                result = {
                    "attempts": attempts,
                    "successes": successes,
                    "pending": not retry[1],
                    "due": retry[0] <= observed_ms,
                }
                if timing:
                    result["deadlineMs"] = retry[0]
                    result["observedMs"] = observed_ms
                    result["overdueMs"] = max(0, observed_ms - retry[0])
                return result
            finally:
                connection.close()
        except sqlite3.Error:
            # Another local Workflow store or a not-yet-created journal.
            continue
    return None


if __name__ == "__main__":
    result = snapshot(sys.argv[1], timing=sys.argv[2:] == ["--timing"])
    if result is None:
        sys.exit(1)
    print(json.dumps(result))
