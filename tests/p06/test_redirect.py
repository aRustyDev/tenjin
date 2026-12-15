import unittest
import requests
from no_redirect import install


class TestRedirectPolicy(unittest.TestCase):
    def test_redirect_is_denied_before_following_location(self):
        install()
        visited = []

        class RedirectAdapter(requests.adapters.BaseAdapter):
            def send(self, request, **kwargs):
                visited.append(request.url)
                response = requests.Response()
                response.status_code = 302
                response.url = request.url
                response.headers['location'] = 'https://outside.invalid/'
                response.request = request
                return response

            def close(self):
                pass

        session = requests.Session()
        session.mount('https://', RedirectAdapter())
        with self.assertRaises(requests.TooManyRedirects):
            session.get('https://bucket.invalid/generation')
        self.assertEqual(visited, ['https://bucket.invalid/generation'])

    def test_normal_response_is_allowed(self):
        response = requests.Response()
        response.status_code = 200
        self.assertIsNone(requests.Session().get_redirect_target(response))


if __name__ == '__main__':
    unittest.main()
