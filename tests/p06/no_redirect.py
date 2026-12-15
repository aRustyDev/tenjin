"""Keep test traffic on the selected origins, including SDK HTTP sessions."""
import requests


def install():
    original = requests.sessions.SessionRedirectMixin.get_redirect_target

    def deny_redirect(session, response):
        if original(session, response) is not None:
            raise requests.TooManyRedirects('Redirects are disabled for this fixture')
        return None

    requests.sessions.SessionRedirectMixin.get_redirect_target = deny_redirect
