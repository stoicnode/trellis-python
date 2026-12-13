"""Stub resolver used by the mail relay for MX lookups."""

import random

from dnslib import DNSRecord, QTYPE, RCODE

from .net import UdpExchange, ExchangeTimeout


class NoSuchDomain(Exception):
    pass


class ResolutionFailed(Exception):
    pass


class Resolver:
    def __init__(self, servers, exchange: UdpExchange, timeout=2.0):
        self._servers = list(servers)
        self._exchange = exchange
        self._timeout = timeout

    def _ask(self, server, name, qtype):
        query = DNSRecord.question(name, qtype)
        reply = DNSRecord.parse(self._exchange.send(server, query.pack(), timeout=self._timeout))
        if reply.header.rcode == RCODE.NXDOMAIN:
            raise NoSuchDomain(name)
        if reply.header.rcode != RCODE.NOERROR:
            raise ResolutionFailed(f"{server} answered {RCODE[reply.header.rcode]}")
        return reply

    def resolve(self, name, qtype="A"):
        servers = random.sample(self._servers, len(self._servers))
        for server in servers:
            try:
                return self._ask(server, name, qtype)
            except (ExchangeTimeout, ResolutionFailed):
                continue
        raise ResolutionFailed(f"no server answered for {name}")

    def mail_hosts(self, domain):
        reply = self.resolve(domain, "MX")
        hosts = sorted((rr.rdata.preference, str(rr.rdata.label)) for rr in reply.rr if rr.rtype == QTYPE.MX)
        if not hosts:
            raise NoSuchDomain(f"{domain} has no MX records")
        return [host for _, host in hosts]
