#!/usr/bin/env python3
"""Call the private Core operator endpoint through a trusted local binding."""
import json
import os
import sys
import urllib.error
import urllib.request
import uuid

if len(sys.argv) != 2:
    raise SystemExit("Usage: TENJIN_CORE_URL=... TENJIN_TOKEN=... python3 scripts/p03/reconcile.py UPLOAD_ID")
upload_id = str(uuid.UUID(sys.argv[1]))
base = os.environ["TENJIN_CORE_URL"].rstrip("/")
token = os.environ["TENJIN_TOKEN"]
request = urllib.request.Request(f"{base}/internal/artifacts/reconcile/{upload_id}", method="POST", headers={"Authorization": f"Bearer {token}"})
try:
    with urllib.request.urlopen(request, timeout=30) as response:
        print(json.dumps(json.load(response), sort_keys=True))
except urllib.error.HTTPError as exc:
    print(f"Reconciliation returned HTTP {exc.code}", file=sys.stderr)
    sys.exit(1)
