"""Only ever use the local Miniflare SDKAdmin composition."""
import os
from urllib.parse import urlsplit

from mlflow import MlflowClient, __version__
from mlflow.exceptions import MlflowException

url = os.environ["TENJIN_URL"]
assert urlsplit(url).hostname in {"localhost", "127.0.0.1", "::1"}
assert __version__ == "3.18.0"
client = MlflowClient(tracking_uri=url, registry_uri=url)
receiver = "https://receiver.invalid/tenjin-test"
events = ["registered_model.created"]
signed = client.create_webhook("signed", receiver, events, secret=os.environ["TEST_SIGNING_KEY"])
unsigned = client.create_webhook("unsigned", receiver, events)
assert signed.status == "ACTIVE" and signed.secret is None
first = client.list_webhooks(max_results=1)
assert len(first) == 1 and first.token
second = client.list_webhooks(max_results=1, page_token=first.token)
assert len(second) == 1 and not second.token
assert {first[0].webhook_id, second[0].webhook_id} == {signed.webhook_id, unsigned.webhook_id}
updated = client.update_webhook(signed.webhook_id, name="renamed", description="fixture")
assert updated.secret is None and updated.name == "renamed"
assert client.get_webhook(signed.webhook_id).description == "fixture"
for webhook, mode in [(signed, "signed"), (unsigned, "unsigned")]:
    result = client.test_webhook(webhook.webhook_id)
    assert result.success and result.response_status == 200
    assert result.response_body == mode
result = client.test_webhook(signed.webhook_id, "model_version_tag.deleted")
assert not result.success and result.response_status == 503 and result.response_body == "busy"
client.delete_webhook(unsigned.webhook_id)
for op in [client.get_webhook, client.delete_webhook, client.test_webhook]:
    try:
        op(unsigned.webhook_id)
    except MlflowException as exc:
        assert exc.error_code == "RESOURCE_DOES_NOT_EXIST", exc.error_code
    else:
        raise AssertionError("Deleted webhook remained visible")
assert [item.name for item in client.list_webhooks()] == ["renamed"]
print("PASS stock SDK six webhook routes, omitted secret preservation, signed and unsigned tests, receiver failure and soft deletion")
