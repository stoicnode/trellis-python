"""Audit bookkeeping shared by the editable record types."""

from datetime import datetime, timezone


class AuditFieldsMixin:
    """Adds creation and modification bookkeeping to a record class.

    Host classes call init_audit_fields() from their own ``__init__``.
    """

    def init_audit_fields(self):
        self.created_at = None
        self.created_by = None
        self.updated_at = None
        self.updated_by = None
        self.revision = 0

    def mark_created(self, user, when=None):
        """Record who created the record and when."""
        self.created_at = when or datetime.now(timezone.utc)
        self.created_by = user

    def mark_updated(self, user, when=None):
        """Record who last changed the record and when."""
        self.updated_at = when or datetime.now(timezone.utc)
        self.updated_by = user

    def increment_revision(self):
        """Advance the revision counter by one."""
        self.revision += 1

    def is_created(self):
        return self.created_at is not None

    def was_modified(self):
        return self.updated_at is not None

    def last_touched_at(self):
        """Return the update time if there is one, else the creation time."""
        return self.updated_at or self.created_at

    def last_touched_by(self):
        """Return the updating user if there is one, else the creator."""
        return self.updated_by or self.created_by
