#!/usr/bin/env python3
"""Call the private Core operator endpoint through a trusted local binding."""
import json
import os
import re
import sys
import urllib.error
import urllib.request
import uuid

if len(sys.argv) == 2:
    action = f"reconcile/{uuid.UUID(sys.argv[1])}"
elif len(sys.argv) == 3 and sys.argv[1] == "--expire" and re.fullmatch(r"[A-Za-z0-9_-]{1,128}", sys.argv[2]):
    action = f"expire/{sys.argv[2]}"
else:
    raise SystemExit("Usage: python3 scripts/p03/reconcile.py UPLOAD_ID | --expire EXPERIMENT_ID")
base = os.environ["TENJIN_CORE_URL"].rstrip("/")
token = os.environ["TENJIN_TOKEN"]
request = urllib.request.Request(f"{base}/internal/artifacts/{action}", method="POST", headers={"Authorization": f"Bearer {token}"})
try:
    with urllib.request.urlopen(request, timeout=30) as response:
        print(json.dumps(json.load(response), sort_keys=True))
except urllib.error.HTTPError as exc:
    print(f"Reconciliation returned HTTP {exc.code}", file=sys.stderr)
    sys.exit(1)
