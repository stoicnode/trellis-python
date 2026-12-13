"""Assembles the account dashboard from three backend services."""

import asyncio
import json
import logging

logger = logging.getLogger(__name__)


async def fetch_profile(transport, account_id):
    """Return the profile dict for an account, or {} if unavailable."""
    try:
        body = await asyncio.wait_for(transport.get("/profiles/%s" % account_id), 2.0)
    except asyncio.TimeoutError:
        logger.warning("profile service timed out for %s", account_id)
        return {}
    except ConnectionError:
        logger.warning("profile service unreachable for %s", account_id)
        return {}
    try:
        return json.loads(body)
    except json.JSONDecodeError:
        logger.warning("profile service sent invalid JSON for %s", account_id)
        return {}


async def fetch_orders(transport, account_id):
    """Return the recent orders for an account, or [] if unavailable."""
    try:
        body = await asyncio.wait_for(transport.get("/orders?account=%s" % account_id), 2.0)
    except asyncio.TimeoutError:
        logger.warning("order service timed out for %s", account_id)
        return []
    except ConnectionError:
        logger.warning("order service unreachable for %s", account_id)
        return []
    try:
        return json.loads(body)["orders"]
    except json.JSONDecodeError:
        logger.warning("order service sent invalid JSON for %s", account_id)
        return []
    except KeyError:
        logger.warning("order service response had no orders for %s", account_id)
        return []


async def fetch_notices(transport, account_id):
    """Return the notices for an account, or [] if unavailable."""
    try:
        body = await asyncio.wait_for(transport.get("/notices/%s" % account_id), 2.0)
    except asyncio.TimeoutError:
        logger.warning("notice service timed out for %s", account_id)
        return []
    except ConnectionError:
        logger.warning("notice service unreachable for %s", account_id)
        return []
    try:
        return json.loads(body)["notices"]
    except json.JSONDecodeError:
        logger.warning("notice service sent invalid JSON for %s", account_id)
        return []
    except KeyError:
        logger.warning("notice service response had no notices for %s", account_id)
        return []


async def build_dashboard(transport, account_id):
    """Return the data needed to render the dashboard page.

    The three backend calls run concurrently; the result has the keys
    ``display_name``, ``orders`` and ``notices``.
    """
    profile, orders, notices = await asyncio.gather(
        fetch_profile(transport, account_id),
        fetch_orders(transport, account_id),
        fetch_notices(transport, account_id),
    )
    try:
        display_name = profile["display_name"]
    except KeyError:
        display_name = "Guest"
    return {"display_name": display_name, "orders": orders, "notices": notices}
