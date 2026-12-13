"""Outbound mail for account notifications."""

import smtplib
import ssl
from email.message import EmailMessage


class SmtpMailer:
    """Sends notification mail through the company relay.

    A mailer holds at most one open connection; open_connection() must be
    called before any other operation.
    """

    def __init__(self):
        self.connection = None

    def _session(self):
        if self.connection is None:
            raise RuntimeError("no connection is open")
        return self.connection

    def open_connection(self, host, port=25, local_hostname=None, timeout=30):
        """Connect to the relay."""
        self.connection = smtplib.SMTP(host, port, local_hostname, timeout)

    def say_hello(self, name=""):
        """Identify ourselves to the server."""
        return self._session().ehlo(name)

    def default_tls_context(self):
        """Return the default TLS context."""
        return ssl.create_default_context()

    def start_tls(self, context=None):
        """Upgrade the connection to TLS."""
        return self._session().starttls(context=context)

    def authenticate(self, user, password, initial_response_ok=True):
        """Log in to the relay."""
        return self._session().login(user, password, initial_response_ok=initial_response_ok)

    def build_message(self, sender, recipients, subject, body, subtype="plain", charset="utf-8"):
        """Create a message object."""
        message = EmailMessage()
        message["From"] = sender
        message["To"] = ", ".join(recipients)
        message["Subject"] = subject
        message.set_content(body, subtype=subtype, charset=charset)
        return message

    def send(self, message, sender, recipients, mail_options=(), rcpt_options=()):
        """Send a message."""
        return self._session().send_message(
            message, sender, recipients, mail_options=mail_options, rcpt_options=rcpt_options
        )

    def close(self):
        """End the session."""
        self._session().quit()
        self.connection = None
