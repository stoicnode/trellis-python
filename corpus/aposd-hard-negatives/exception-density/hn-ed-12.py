import threading
import time

import requests


class ReauthenticationRequired(Exception):
    """The refresh token was revoked; the user has to sign in again."""


class TokenEndpointDown(Exception):
    pass


class OAuthSession:
    def __init__(self, token_url, client_id, refresh_token, http=None, clock=time.time):
        self._token_url = token_url
        self._client_id = client_id
        self._refresh_token = refresh_token
        self._http = http or requests.Session()
        self._clock = clock
        self._lock = threading.Lock()
        self._access_token = None
        self._expires_at = 0.0

    def _refresh(self):
        try:
            response = self._http.post(self._token_url, data={
                "grant_type": "refresh_token",
                "refresh_token": self._refresh_token,
                "client_id": self._client_id,
            }, timeout=10)
        except requests.RequestException as error:
            raise TokenEndpointDown(str(error)) from error
        if response.status_code == 400 and response.json().get("error") == "invalid_grant":
            raise ReauthenticationRequired()
        if response.status_code >= 500:
            raise TokenEndpointDown(f"token endpoint returned {response.status_code}")
        body = response.json()
        self._access_token = body["access_token"]
        self._refresh_token = body.get("refresh_token", self._refresh_token)
        self._expires_at = self._clock() + body["expires_in"] - 30

    def access_token(self):
        with self._lock:
            if self._access_token is None or self._clock() >= self._expires_at:
                self._refresh()
            return self._access_token

    def get(self, url, **kwargs):
        response = self._http.get(url, headers={"Authorization": f"Bearer {self.access_token()}"}, **kwargs)
        if response.status_code == 401:
            with self._lock:
                self._refresh()
            response = self._http.get(url, headers={"Authorization": f"Bearer {self._access_token}"}, **kwargs)
        if response.status_code == 401:
            raise ReauthenticationRequired()
        return response

    def revoke(self, revoke_url):
        with self._lock:
            response = self._http.post(revoke_url, data={"token": self._refresh_token, "client_id": self._client_id}, timeout=10)
            if response.status_code >= 500:
                raise TokenEndpointDown(f"revocation endpoint returned {response.status_code}")
            self._access_token = None
            self._expires_at = 0.0
