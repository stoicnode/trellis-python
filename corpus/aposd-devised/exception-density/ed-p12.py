"""Sets up the resources a newly registered tenant needs."""

import logging

logger = logging.getLogger(__name__)


def provision_tenant(tenant, database, storage, mailer, billing, search):
    """Create everything a new tenant needs.

    Returns the names of the steps that failed, in the order they ran; an
    empty list means the tenant is fully set up.
    """
    failed = []

    try:
        database.create_schema(tenant.slug)
    except Exception as error:
        logger.warning("create_schema failed for %s: %s", tenant.slug, error)
        failed.append("schema")

    try:
        database.run_migrations(tenant.slug)
    except Exception as error:
        logger.warning("run_migrations failed for %s: %s", tenant.slug, error)
        failed.append("migrations")

    try:
        storage.create_bucket("tenant-" + tenant.slug)
    except Exception as error:
        logger.warning("create_bucket failed for %s: %s", tenant.slug, error)
        failed.append("bucket")

    try:
        search.create_index(tenant.slug)
    except Exception as error:
        logger.warning("create_index failed for %s: %s", tenant.slug, error)
        failed.append("index")

    try:
        customer_id = billing.create_customer(tenant.name, tenant.owner_email)
    except Exception as error:
        logger.warning("create_customer failed for %s: %s", tenant.slug, error)
        failed.append("customer")
        customer_id = None

    try:
        billing.start_trial(customer_id, days=14)
    except Exception as error:
        logger.warning("start_trial failed for %s: %s", tenant.slug, error)
        failed.append("trial")

    try:
        database.insert_owner(tenant.slug, tenant.owner_email)
    except Exception as error:
        logger.warning("insert_owner failed for %s: %s", tenant.slug, error)
        failed.append("owner")

    try:
        mailer.send_welcome(tenant.owner_email, tenant.name)
    except Exception as error:
        logger.warning("send_welcome failed for %s: %s", tenant.slug, error)
        failed.append("welcome")

    return failed
