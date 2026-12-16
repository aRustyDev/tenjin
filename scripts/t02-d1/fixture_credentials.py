"""Construct fixture-only application credential rows without contacting a provider.

Returns a secret token and parameterized SQL separately. The caller owns secret
custody and atomic execution. These statements are not connected to hosted.py.
"""
import hashlib
import re
import secrets
import time


def prepare_fixture(now=None, lifetime_seconds=300):
    if isinstance(lifetime_seconds, bool) or not isinstance(lifetime_seconds, int) or not 1 <= lifetime_seconds <= 900:
        raise ValueError('fixture lifetime must be between 1 and 900 seconds')
    now = int(time.time()) if now is None else now
    if isinstance(now, bool) or not isinstance(now, int) or now < 0:
        raise ValueError('invalid fixture creation time')
    suffix = secrets.token_hex(8)
    credential_id = 't02-fixture-' + suffix
    model_name = 't02-fixture-model-' + suffix
    token = secrets.token_urlsafe(32)
    if not re.fullmatch(r'[A-Za-z0-9._~-]{16,256}', token):
        raise ValueError('generated token is incompatible with Gateway')
    digest = hashlib.sha256(token.encode('ascii')).hexdigest()
    statements = [
        ('INSERT INTO credentials(id,digest,revoked,expires_at) VALUES (?,?,0,?)',
         (credential_id, digest, now + lifetime_seconds)),
        ('INSERT INTO experiment_creators(credential_id) VALUES (?)', (credential_id,)),
        ('INSERT INTO model_permissions(credential_id,name,action) VALUES (?,?,?)',
         (credential_id, model_name, 'read')),
        ('INSERT INTO model_permissions(credential_id,name,action) VALUES (?,?,?)',
         (credential_id, model_name, 'write')),
    ]
    return {'token': token, 'credential_id': credential_id, 'model_name': model_name,
            'expires_at': now + lifetime_seconds, 'statements': statements}
