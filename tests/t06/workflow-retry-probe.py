"""Inspect only the pinned local Miniflare Workflow's retry metadata."""
import glob
import json
import sqlite3
import sys

for path in glob.glob(sys.argv[1] + '/workflows/*/*.sqlite'):
    try:
        connection = sqlite3.connect('file:' + path + '?mode=ro', uri=True)
        failed = connection.execute(
            "SELECT metadata FROM states WHERE event=12 AND target='export-page-1-1'"
        ).fetchall()
        queued = connection.execute(
            'SELECT count(*) FROM priority_queue WHERE entryType=0 AND action=1'
        ).fetchone()[0]
        if queued and any(json.loads(row[0]).get('retryDelayMs') == 10000 for row in failed):
            sys.exit(0)
    except (sqlite3.Error, ValueError):
        pass
sys.exit(1)
