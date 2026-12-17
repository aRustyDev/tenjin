"""Offline-only lifecycle model; deliberately has no real provider adapter or CLI.

The caller owns persistence of any recovery handle. An exception after create is
ambiguous: inventory and review are required before any further mutation.
"""
import importlib.util
from pathlib import Path

spec = importlib.util.spec_from_file_location('preflight', Path(__file__).with_name('preflight.py'))
preflight = importlib.util.module_from_spec(spec)
spec.loader.exec_module(preflight)


class LifecycleError(Exception):
    pass


def same_target(actual, target):
    return isinstance(actual, dict) and all(actual.get(k) == target[k] for k in ('account_id', 'database_id', 'database_name'))


def provision(provider, target):
    """Exercise ordering against an injected simulated provider only."""
    preflight.inspect_config(target)
    if provider.find_by_name(target['account_id'], target['database_name']) != []:
        raise LifecycleError('name already exists or inventory is ambiguous')
    # A create response can be lost after commit. Never retry or infer an ID.
    created = provider.create(target['account_id'], target['database_name'])
    if not same_target(created, target):
        raise LifecycleError('create receipt mismatch; reconcile inventory before cleanup')
    if not same_target(provider.get(target['account_id'], target['database_id']), target):
        raise LifecycleError('identity readback mismatch; reconcile before cleanup')
    return dict(target)


def teardown(operator, verifier, target):
    """Delete only the exact recorded target, then require separate readback."""
    preflight.inspect_config(target)
    if operator is verifier:
        raise LifecycleError('independent verifier required')
    if not same_target(operator.get(target['account_id'], target['database_id']), target):
        raise LifecycleError('identity mismatch; refusing deletion')
    operator.delete(target['account_id'], target['database_id'])
    confirm_absent(verifier, target)


def confirm_absent(verifier, target):
    """Read-only reconciliation; a caller must establish verifier independence."""
    preflight.inspect_config(target)
    # None alone represents a positively observed absence; errors propagate.
    if verifier.get(target['account_id'], target['database_id']) is not None:
        raise LifecycleError('independent absence not confirmed')
