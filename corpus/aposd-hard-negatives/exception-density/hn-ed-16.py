"""Outbound notification mail."""

import smtplib
import ssl
from email.message import EmailMessage

from .addresses import mark_undeliverable


class MailConfigurationError(Exception):
    pass


class MailRelayUnavailable(Exception):
    pass


class Mailer:
    def __init__(self, host, port, username, password, sender):
        self._host, self._port = host, port
        self._username, self._password = username, password
        self._sender = sender
        self._smtp = None

    def _secure(self, smtp):
        try:
            smtp.starttls(context=ssl.create_default_context())
            smtp.login(self._username, self._password)
        except smtplib.SMTPNotSupportedError as error:
            raise MailConfigurationError("relay does not offer STARTTLS") from error
        except smtplib.SMTPAuthenticationError as error:
            raise MailConfigurationError("relay rejected the configured credentials") from error

    def _connect(self):
        smtp = smtplib.SMTP(self._host, self._port, timeout=20)
        try:
            self._secure(smtp)
        except MailConfigurationError:
            smtp.close()
            raise
        return smtp

    def _deliver(self, message):
        if self._smtp is None:
            self._smtp = self._connect()
        try:
            return self._smtp.send_message(message)
        except smtplib.SMTPServerDisconnected:
            self._smtp = self._connect()
            return self._smtp.send_message(message)

    def send(self, recipients, subject, body):
        message = EmailMessage()
        message["From"], message["To"], message["Subject"] = self._sender, ", ".join(recipients), subject
        message.set_content(body)
        try:
            refused = self._deliver(message)
        except smtplib.SMTPRecipientsRefused as error:
            refused = error.recipients
        except (ConnectionError, TimeoutError, smtplib.SMTPServerDisconnected, smtplib.SMTPConnectError) as error:
            raise MailRelayUnavailable(str(error)) from error
        for address in refused:
            mark_undeliverable(address)
        return [address for address in recipients if address not in refused]
