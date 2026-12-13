"""Events in the shared team calendar."""

from datetime import datetime
from typing import Any, Dict, List, Optional


class CalendarBridge:
    """Reads and writes events through the calendar vendor's client."""

    def __init__(self, client: Any, audit_trail: Optional[List[tuple]] = None) -> None:
        self._client = client
        self._audit_trail = audit_trail

    def _record(self, operation: str, calendar_id: str) -> None:
        if self._audit_trail is not None:
            self._audit_trail.append((operation, calendar_id))

    def create_event(self, calendar_id: str, title: str, starts_at: datetime,
                     ends_at: datetime, attendees: Optional[List[str]] = None,
                     location: Optional[str] = None) -> Dict[str, Any]:
        """Add an event and return the vendor's event resource."""
        if calendar_id is None:
            raise ValueError("calendar_id is required")
        if attendees is None:
            attendees = []
        arguments: Dict[str, Any] = {
            "calendar_id": calendar_id,
            "title": title,
            "starts_at": starts_at,
            "ends_at": ends_at,
            "attendees": attendees,
        }
        if location is not None:
            arguments["location"] = location
        event = self._client.create_event(**arguments)
        self._record("create_event", calendar_id)
        return event

    def update_event(self, calendar_id: str, event_id: str, changes: Optional[Dict[str, Any]] = None,
                     notify_attendees: Optional[bool] = None) -> Dict[str, Any]:
        if calendar_id is None:
            raise ValueError("calendar_id is required")
        if event_id is None:
            raise ValueError("event_id is required")
        if changes is None:
            changes = {}
        arguments: Dict[str, Any] = {
            "calendar_id": calendar_id,
            "event_id": event_id,
            "changes": changes,
        }
        if notify_attendees is not None:
            arguments["notify_attendees"] = notify_attendees
        event = self._client.update_event(**arguments)
        self._record("update_event", calendar_id)
        return event

    def cancel_event(self, calendar_id: str, event_id: str,
                     reason: Optional[str] = None) -> None:
        if calendar_id is None:
            raise ValueError("calendar_id is required")
        if event_id is None:
            raise ValueError("event_id is required")
        arguments: Dict[str, Any] = {"calendar_id": calendar_id, "event_id": event_id}
        if reason is not None:
            arguments["reason"] = reason
        self._client.cancel_event(**arguments)
        self._record("cancel_event", calendar_id)

    def list_events(self, calendar_id: str, starts_after: Optional[datetime] = None,
                    starts_before: Optional[datetime] = None,
                    page_token: Optional[str] = None) -> Dict[str, Any]:
        """Return one page of events as the vendor sends it."""
        if calendar_id is None:
            raise ValueError("calendar_id is required")
        arguments: Dict[str, Any] = {"calendar_id": calendar_id}
        if starts_after is not None:
            arguments["starts_after"] = starts_after
        if starts_before is not None:
            arguments["starts_before"] = starts_before
        if page_token is not None:
            arguments["page_token"] = page_token
        page = self._client.list_events(**arguments)
        self._record("list_events", calendar_id)
        return page
