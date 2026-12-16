"""Local-only model of the Tenjin to Aethersprite compatibility boundary.

This fixture does not implement the deployed transport or persist a delivery.
It accepts only loopback destinations and never reads cloud credentials.
"""
import base64
import hashlib
import hmac
import http.client
import json
import socket
import uuid
from urllib.parse import urlsplit


def wire_body(event):
    return json.dumps(event, ensure_ascii=True).encode('utf-8')


def headers_for(body, delivery_id, timestamp, key=None):
    headers = {'Content-Type': 'application/json', 'X-MLflow-Delivery-Id': delivery_id,
               'X-MLflow-Timestamp': str(timestamp)}
    if key is not None:
        message = delivery_id.encode() + b'.' + str(timestamp).encode() + b'.' + body
        headers['X-MLflow-Signature'] = 'v1,' + base64.b64encode(
            hmac.new(key.encode(), message, hashlib.sha256).digest()).decode()
    return headers


def send_loopback(url, body, headers, timeout=0.2, *, details=False):
    target = urlsplit(url)
    if target.scheme != 'http' or target.hostname != '127.0.0.1' or not target.port or target.username or target.password or target.query or target.fragment:
        raise ValueError('fixture permits only explicit IPv4 loopback HTTP')
    conn = http.client.HTTPConnection(target.hostname, target.port, timeout=timeout)
    try:
        conn.request('POST', target.path or '/', body=body, headers=headers)
        response = conn.getresponse()
        response_body = response.read().decode("utf-8", errors="replace")
        return (response.status, response_body) if details else response.status
    except (OSError, socket.timeout, http.client.HTTPException):
        return None
    finally:
        conn.close()


class LocalTransport:
    """A single in-memory fenced transport for deterministic local tests."""
    def __init__(self, subscribers, secrets):
        self.subscribers = subscribers
        self.secrets = secrets
        self.deliveries = {}
        self.replays = {}
        self.audit = []
        self.unsupported = {}

    def update_policy(self, subscriber, revision, *, authorized, key_ref=...):
        if not authorized:
            raise PermissionError('update denied')
        policy = self.subscribers[subscriber]
        if revision <= policy['revision']:
            raise ValueError('revision must increase')
        policy['revision'] = revision
        if key_ref is not ...:
            policy['key_ref'] = key_ref

    def admit_pending(self, db, timestamp, event_time):
        """Read committed synthetic Core rows, without changing the outbox."""
        if db.in_transaction:
            raise ValueError('fixture requires a committed transaction')
        rows = db.execute('''SELECT e.id, e.event_type, e.payload, d.subscription_id,
            d.subscription_revision FROM registry_events e JOIN webhook_deliveries d
            ON d.event_id=e.id WHERE d.state='pending' ORDER BY e.id,d.subscription_id''').fetchall()
        deliveries = []
        for event_id, event_type, payload, subscriber, revision in rows:
            identity = (event_id, subscriber, revision, 0)
            if event_type != 'registered_model.created':
                self.unsupported[identity] = 'unsupported event type'
                continue
            try:
                data = json.loads(payload)
                if not isinstance(data.get('name'), str):
                    raise ValueError('missing name')
            except (ValueError, TypeError, AttributeError):
                self.unsupported[identity] = 'invalid event payload'
                continue
            event = {'entity': 'registered_model', 'action': 'created', 'timestamp': event_time,
                     'data': {'name': data['name'], 'tags': {}, 'description': ''}}
            identifier = str(uuid.uuid5(uuid.NAMESPACE_URL, json.dumps(identity)))
            old = self.deliveries.get(identifier)
            if old is not None:
                event['timestamp'] = old['event']['timestamp']
                if event != old['event']:
                    self.unsupported[identity] = 'changed event payload'
                    continue
            self.unsupported.pop(identity, None)
            deliveries.append(self.admit(event_id, subscriber, revision, event,
                                          old['timestamp'] if old else timestamp))
        return deliveries

    def admit(self, event_id, subscriber, revision, event, timestamp, generation=0):
        identity = (event_id, subscriber, revision, generation)
        identifier = str(uuid.uuid5(uuid.NAMESPACE_URL, json.dumps(identity)))
        existing = self.deliveries.get(identifier)
        if existing is not None and (existing['event'] != event or existing['timestamp'] != timestamp):
            raise ValueError('delivery identity reused with different content')
        self.deliveries.setdefault(identifier, {'identity': identity, 'event': json.loads(json.dumps(event)),
            'timestamp': timestamp, 'outcome': 'pending', 'dispatch': False, 'fence': 0})
        return identifier

    def claim(self, identifier):
        row = self.deliveries[identifier]
        if row['outcome'] == 'success':
            return None
        row['fence'] += 1
        return row['fence']

    def dispatch_mark(self, identifier):
        self.deliveries[identifier]['dispatch'] = True

    def settle(self, identifier, fence, status):
        row = self.deliveries[identifier]
        if row['outcome'] == 'success' or row['fence'] != fence:
            return False
        if status is not None and 200 <= status < 300:
            row['outcome'] = 'success'
        elif status is not None and 400 <= status < 500 and status != 429:
            row['outcome'] = 'failed'
        else:
            row['outcome'] = 'pending'
        return True

    def dead_letter(self, identifier):
        row = self.deliveries[identifier]
        if row['outcome'] == 'success':
            return False
        row['outcome'] = 'exhausted'
        return True

    def attempt(self, identifier):
        row = self.deliveries[identifier]
        if row['outcome'] in ('success', 'failed', 'exhausted', 'suppressed'):
            return None
        subscriber, revision = row['identity'][1:3]
        policy = self.subscribers[subscriber]
        if not policy['enabled'] or not policy['approved'] or policy['revision'] != revision:
            row['outcome'] = 'suppressed'
            return None
        key_ref = policy.get('key_ref')
        if key_ref is not None and key_ref not in self.secrets:
            return None
        fence = self.claim(identifier)
        if fence is None:
            return None
        body = wire_body(row['event'])
        status = send_loopback(policy['url'], body, headers_for(body, identifier, row['timestamp'],
            self.secrets[key_ref] if key_ref is not None else None))
        self.settle(identifier, fence, status)
        return status

    def replay(self, identifier, command, authorized):
        if not authorized:
            raise PermissionError('replay denied')
        row = self.deliveries[identifier]
        event_id, subscriber, _, generation = row['identity']
        policy = self.subscribers[subscriber]
        if not policy['enabled'] or not policy['approved']:
            raise PermissionError('current subscription is unavailable')
        # A command is scoped to its source; retries do not allocate another replay.
        key = (identifier, command)
        if key not in self.replays:
            next_generation = max((r['identity'][3] for r in self.deliveries.values()
                if r['identity'][0] == event_id and r['identity'][1] == subscriber), default=generation) + 1
            self.replays[key] = self.admit(event_id, subscriber, policy['revision'],
                                           row['event'], row['timestamp'], next_generation)
            self.audit.append(('replay', identifier, self.replays[key]))
        return self.replays[key]


def synchronous_test(url, event, timestamp, key, credential, expected_credential):
    """Synthetic SDK-admin boundary; credentials are fixture values only."""
    if not credential or not expected_credential or not hmac.compare_digest(credential, expected_credential):
        raise PermissionError('test denied')
    identifier = str(uuid.uuid4())
    body = wire_body(event)
    # A timeout may follow a receiver side effect; never resend automatically.
    response = send_loopback(url, body, headers_for(body, identifier, timestamp, key), details=True)
    if response is None:
        return {'success': False, 'response_status': None, 'response_body': None,
                'error_message': 'Failed to test webhook: local delivery failed'}
    status, response_body = response
    return {'success': status < 400, 'response_status': status, 'response_body': response_body,
            'error_message': None}
