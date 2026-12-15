"""Test-only fault under requests.put, without patching the MLflow SDK."""
import threading
from urllib.parse import parse_qs, urlsplit

import requests


class InterruptedPart:
    def __init__(self, real_put):
        self.real_put = real_put
        self.first_done = threading.Event()
        self.first = False
        self.fired = False
        self.yielded = False
        self.raised = False

    def put(self, url, **kwargs):
        part = parse_qs(urlsplit(url).query).get('partNumber', [''])[0]
        if part == '1':
            try:
                response = self.real_put(url, **kwargs)
                self.first = response.ok
                return response
            finally:
                self.first_done.set()
        if part == '2' and not self.fired:
            if not self.first_done.wait(30) or not self.first:
                raise AssertionError('first part did not complete')
            self.fired = True
            data = kwargs['data']
            assert len(data) == 8 * 1024 * 1024
            fault = self
            class PartialBody:
                def __len__(self):
                    return len(data)
                def __iter__(self):
                    fault.yielded = True
                    yield data[:1024 * 1024]
                    fault.raised = True
                    raise requests.ConnectionError('intentional partial body')
            kwargs['data'] = PartialBody()
        return self.real_put(url, **kwargs)
