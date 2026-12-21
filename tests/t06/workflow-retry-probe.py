"""Read only the pinned fixture's attempt counts and pending retry state."""
import glob
import json
from pathlib import Path
import sqlite3
import sys
import time


def snapshot(root):
    # Miniflare 5.20261129.0-beta writes an append-only add/remove journal.
    # A historical enqueue alone is not proof that the retry is still pending.
    for path in glob.glob(root + "/workflows/*/*.sqlite"):
        try:
            connection = sqlite3.connect(Path(path).as_uri() + "?mode=ro", uri=True)
            try:
                connection.execute("BEGIN")
                events = connection.execute(
                    "SELECT event, json_extract(metadata,'$.retryDelayMs') FROM states "
                    "WHERE target='export-page-1-1' AND event IN (10,11,12)"
                ).fetchall()
                if not any(event == 12 and delay == 10000 for event, delay in events):
                    continue
                # Match exactly the failed attempt. A later finalization retry
                # or another step must not be mistaken for the interrupted page.
                retry = connection.execute(
                    "SELECT q.target_timestamp, EXISTS (SELECT 1 FROM priority_queue d "
                    "WHERE d.entryType=0 AND d.hash=q.hash AND d.action=0 AND d.id>q.id) "
                    "FROM priority_queue q JOIN states s "
                    "ON q.hash=s.groupKey || '-' || json_extract(s.metadata,'$.attempt') "
                    "WHERE q.entryType=0 AND q.action=1 AND s.event=12 "
                    "AND s.target='export-page-1-1' AND json_extract(s.metadata,'$.attempt')=1 "
                    "ORDER BY q.id LIMIT 1"
                ).fetchone()
                if retry is None:
                    continue
                return {
                    "attempts": sum(event == 10 for event, _ in events),
                    "successes": sum(event == 11 for event, _ in events),
                    "pending": not retry[1],
                    "due": retry[0] <= time.time_ns() // 1_000_000,
                }
            finally:
                connection.close()
        except sqlite3.Error:
            # Another local Workflow store or a not-yet-created journal.
            continue
    return None


if __name__ == "__main__":
    result = snapshot(sys.argv[1])
    if result is None:
        sys.exit(1)
    print(json.dumps(result))
