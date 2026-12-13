"""Connection settings for the reporting database."""


class ConnectionSettings:
    """Holds the parameters used to open a reporting database connection."""

    def __init__(self):
        self._host = "localhost"
        self._port = 5432
        self._database = "reports"
        self._username = None
        self._password = None
        self._timeout_seconds = 30
        self._use_tls = False

    def get_host(self):
        return self._host

    def set_host(self, host):
        self._host = host

    def get_port(self):
        return self._port

    def set_port(self, port):
        self._port = port

    def get_database(self):
        return self._database

    def set_database(self, database):
        self._database = database

    def get_username(self):
        return self._username

    def set_username(self, username):
        self._username = username

    def get_password(self):
        return self._password

    def set_password(self, password):
        self._password = password

    def get_timeout_seconds(self):
        return self._timeout_seconds

    def set_timeout_seconds(self, timeout_seconds):
        self._timeout_seconds = timeout_seconds

    def get_use_tls(self):
        return self._use_tls

    def set_use_tls(self, use_tls):
        self._use_tls = use_tls
