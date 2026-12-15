"""Check captured MLflow webhook records without modifying their wire bytes."""
import argparse
import json
from pathlib import Path
from receiver import verify_signature


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('capture', type=Path)
    parser.add_argument('--secret', required=True, help='synthetic fixture secret only')
    args = parser.parse_args()
    records = json.loads(args.capture.read_text())['records']
    signed = unsigned = 0
    for record in records:
        headers = {key.lower(): value for key, value in record['headers'].items()}
        body = record['body_utf8'].encode('utf-8')
        payload = json.loads(body)
        for field in ('entity', 'action', 'timestamp', 'data'):
            assert field in payload, (record['case'], field)
        assert headers.get('x-mlflow-delivery-id'), record['case']
        assert headers.get('x-mlflow-timestamp'), record['case']
        if 'x-mlflow-signature' in headers:
            assert verify_signature(body, headers, args.secret), record['case']
            signed += 1
        else:
            unsigned += 1
    assert signed and unsigned, (signed, unsigned)
    print(f'Compared {len(records)} upstream records: {signed} signed, {unsigned} unsigned')


if __name__ == '__main__':
    main()
