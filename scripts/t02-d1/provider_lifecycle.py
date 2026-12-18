"""Offline provider lifecycle model. Only the in-memory HTTP simulator is accepted.

D1 is observed only: OpenTofu remains its sole lifecycle owner.
"""
import json
import os
import tempfile
import threading
import uuid
from pathlib import Path


class LifecycleError(Exception):
    pass


class Journal:
    def __init__(self, path):
        self.path = Path(path)

    def read(self):
        try:
            record = json.loads(self.path.read_text())
        except (OSError, UnicodeError, ValueError) as exc:
            raise LifecycleError('unreadable receipt; hold for manual recovery') from exc
        if not isinstance(record, dict) or set(record) != {'version', 'target', 'action', 'state', 'operator', 'verifier', 'simulation'}:
            raise LifecycleError('incomplete receipt; hold for manual recovery')
        return record

    def reserve(self, value):
        self.path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        fd = os.open(self.path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(fd, 'w') as stream:
            json.dump(value, stream, sort_keys=True)
            stream.flush()
            os.fsync(stream.fileno())
        directory = os.open(self.path.parent, os.O_RDONLY)
        try:
            os.fsync(directory)
        finally:
            os.close(directory)

    def write(self, value):
        self.path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        fd, tmp = tempfile.mkstemp(dir=self.path.parent, prefix='.receipt-')
        try:
            with os.fdopen(fd, 'w') as stream:
                json.dump(value, stream, sort_keys=True)
                stream.flush()
                os.fsync(stream.fileno())
            os.replace(tmp, self.path)
            directory = os.open(self.path.parent, os.O_RDONLY)
            try:
                os.fsync(directory)
            finally:
                os.close(directory)
        finally:
            if os.path.exists(tmp):
                os.unlink(tmp)


class SimulatedHTTP:
    """Deterministic in-memory HTTP-shaped fixture, with no socket or callback."""
    def __init__(self, page_size=2):
        if type(page_size) is not int or page_size < 1:
            raise LifecycleError('invalid page size')
        self.instance_id = uuid.uuid4().hex
        self.lock = threading.RLock()
        self.page_size = page_size
        self.resources = {}
        self.calls = []
        self.fault = None
        self.fail_page = None

    def request(self, method, path, body, identity):
        self.calls.append((method, path, identity))
        if method == 'GET' and self.fault == 'deny_read':
            return {'status': 403}
        if path.startswith('/inventory/'):
            if method != 'GET':
                return {'status': 405}
            page = int(path.rsplit('/', 1)[1])
            if self.fail_page == page:
                return {'status': 503}
            values = sorted(self.resources.values(), key=lambda item: item['id'])
            start = (page - 1) * self.page_size
            return {'status': 200, 'result': {'items': values[start:start+self.page_size],
                    'next': page + 1 if start+self.page_size < len(values) else None}}
        key = path.removeprefix('/resources/')
        if method == 'GET':
            return {'status': 200, 'result': self.resources.get(key)}
        with self.lock:
            if method == 'PUT':
                if key in self.resources or any(
                    all(item[field] == body[field] for field in ('account', 'kind', 'name'))
                    for item in self.resources.values()
                ):
                    return {'status': 409}
                self.resources[key] = dict(body)
            elif method == 'DELETE':
                if self.resources.get(key) != body:
                    return {'status': 409}
                self.resources.pop(key)
            else:
                return {'status': 405}
        if self.fault == 'lost_mutation':
            raise TimeoutError('simulated lost response')
        return {'status': 200, 'result': self.resources.get(key)}


class Provider:
    """HTTP-shaped interface restricted to the exact built-in simulator type."""
    def __init__(self, transport, identity, role):
        if type(transport) is not SimulatedHTTP or not isinstance(identity, str) or not identity or role not in ('operator', 'verifier'):
            raise LifecycleError('invalid simulated context')
        self.transport, self.identity, self.role = transport, identity, role

    def request(self, method, path, body=None):
        if self.role == 'verifier' and method != 'GET':
            raise LifecycleError('verifier is read-only')
        response = SimulatedHTTP.request(self.transport, method, path, body, self.identity)
        if not isinstance(response, dict) or response.get('status') != 200 or 'result' not in response:
            raise LifecycleError('provider response unavailable or invalid')
        return response['result']

    def get(self, target):
        value = self.request('GET', '/resources/' + target['id'])
        if value is not None and value != target:
            raise LifecycleError('identity mismatch')
        return value

    def inventory(self, target):
        page, values, seen, ids = 1, [], set(), set()
        while page is not None:
            if type(page) is not int or page < 1 or page in seen or len(seen) >= 10000:
                raise LifecycleError('invalid or incomplete inventory pagination')
            seen.add(page)
            result = self.request('GET', '/inventory/' + str(page))
            if not isinstance(result, dict) or set(result) != {'items', 'next'} or not isinstance(result['items'], list):
                raise LifecycleError('invalid inventory page')
            for item in result['items']:
                target_ok(item)
                if item['id'] in ids:
                    raise LifecycleError('duplicate inventory identity')
                ids.add(item['id'])
                if item['account'] == target['account'] and item['kind'] == target['kind'] and item['name'] == target['name']:
                    values.append(item)
            if result['next'] is not None and (type(result['next']) is not int or result['next'] != page + 1):
                raise LifecycleError('invalid or incomplete inventory pagination')
            page = result['next']
        return values


def contexts(operator, verifier):
    if operator.role != 'operator' or verifier.role != 'verifier' or operator.identity == verifier.identity or operator.transport is not verifier.transport:
        raise LifecycleError('distinct operator and verifier identities required')


def target_ok(target):
    if not isinstance(target, dict) or set(target) != {'account', 'kind', 'name', 'id'}:
        raise LifecycleError('invalid identity')
    if any(not isinstance(v, str) or not v or '/' in v for v in target.values()):
        raise LifecycleError('invalid identity')
    if target['kind'] not in ('worker', 'secret', 'd1'):
        raise LifecycleError('unsupported kind')


def mutate(operator, verifier, journal, target, action):
    contexts(operator, verifier)
    target_ok(target)
    if target['kind'] == 'd1':
        raise LifecycleError('D1 is owned by OpenTofu')
    if action not in ('create', 'delete'):
        raise LifecycleError('invalid action')
    if journal.path.exists():
        raise LifecycleError('existing receipt requires reconciliation')
    matches = operator.inventory(target)
    if action == 'create' and matches:
        raise LifecycleError('name already exists')
    if action == 'delete' and matches != [target]:
        raise LifecycleError('name inventory mismatch')
    current = operator.get(target)
    if (action == 'create' and current is not None) or (action == 'delete' and current is None):
        raise LifecycleError('unexpected initial state')
    record = {'version': 1, 'target': target, 'action': action, 'state': 'pending',
              'operator': operator.identity, 'verifier': verifier.identity,
              'simulation': operator.transport.instance_id}
    try:
        journal.reserve(record)  # exclusive durable intent precedes every mutation
    except FileExistsError as exc:
        raise LifecycleError('existing receipt requires reconciliation') from exc
    try:
        operator.request('PUT' if action == 'create' else 'DELETE', '/resources/' + target['id'], target)
    except Exception as exc:
        raise LifecycleError('ambiguous mutation; reconcile read-only') from exc
    return reconcile(verifier, journal)


def reconcile(verifier, journal):
    record = journal.read()
    target_ok(record['target'])
    if verifier.role != 'verifier' or verifier.identity != record['verifier'] or verifier.identity == record['operator'] or verifier.transport.instance_id != record.get('simulation'):
        raise LifecycleError('wrong verifier identity')
    if record['version'] != 1 or record['state'] not in ('pending', 'confirmed') or record['action'] not in ('create', 'delete'):
        raise LifecycleError('invalid receipt')
    matches = verifier.inventory(record['target'])
    found = verifier.get(record['target'])
    expected = record['action'] == 'create'
    if (found is not None) != expected or matches != ([record['target']] if expected else []):
        raise LifecycleError('outcome unresolved; no mutation attempted')
    record['state'] = 'confirmed'
    journal.write(record)
    return record
