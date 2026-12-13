"""Bulk import of customer records from partner CSV exports."""

import csv
from dataclasses import dataclass, field
from datetime import date


class HeaderMismatch(Exception):
    pass


class TooManyRejected(Exception):
    pass


class RowRejected(Exception):
    def __init__(self, column, message):
        super().__init__(f"{column}: {message}")
        self.column = column


REQUIRED = ("external_id", "email", "signup_date", "country")


@dataclass
class ImportReport:
    imported: list = field(default_factory=list)
    rejected: dict = field(default_factory=dict)


def _parse_row(row):
    if "@" not in row["email"]:
        raise RowRejected("email", "not an address")
    try:
        signed_up = date.fromisoformat(row["signup_date"])
    except ValueError:
        raise RowRejected("signup_date", f"{row['signup_date']!r} is not YYYY-MM-DD") from None
    if len(row["country"]) != 2:
        raise RowRejected("country", "expected an ISO 3166 alpha-2 code")
    return {"external_id": row["external_id"], "email": row["email"].lower(),
            "signup_date": signed_up, "country": row["country"].upper()}


def _check_header(fieldnames):
    missing = [name for name in REQUIRED if name not in (fieldnames or [])]
    if missing:
        raise HeaderMismatch(f"missing columns: {', '.join(missing)}")


def import_file(handle, save, max_rejected_share=0.2):
    reader = csv.DictReader(handle)
    _check_header(reader.fieldnames)
    report, records = ImportReport(), []
    for line_number, row in enumerate(reader, start=2):
        try:
            records.append(_parse_row(row))
        except RowRejected as rejected:
            report.rejected[line_number] = str(rejected)
    total = len(records) + len(report.rejected)
    if total and len(report.rejected) / total > max_rejected_share:
        raise TooManyRejected(f"{len(report.rejected)} of {total} rows rejected; nothing imported")
    for record in records:
        save(record)
        report.imported.append(record["external_id"])
    return report
