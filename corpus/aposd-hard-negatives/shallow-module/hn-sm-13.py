from typing import Any, Iterable, Optional

from .db import Session
from .models import Invoice


class TenantInvoices:
    """Invoice access for one tenant; rows of other tenants are unreachable."""

    def __init__(self, session: Session, tenant_id: int):
        self._session = session
        self._tenant_id = tenant_id

    def get(self, invoice_id: int) -> Optional[Invoice]:
        return self._session.query(Invoice).filter_by(tenant_id=self._tenant_id, id=invoice_id).one_or_none()

    def all(self) -> Iterable[Invoice]:
        return self._session.query(Invoice).filter_by(tenant_id=self._tenant_id).order_by(Invoice.issued_at)

    def add(self, **fields: Any) -> Invoice:
        invoice = Invoice(tenant_id=self._tenant_id, **fields)
        self._session.add(invoice)
        return invoice

    def remove(self, invoice_id: int) -> int:
        return self._session.query(Invoice).filter_by(tenant_id=self._tenant_id, id=invoice_id).delete()
