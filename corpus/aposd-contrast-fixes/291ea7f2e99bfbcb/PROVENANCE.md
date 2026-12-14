# Provenance: 291ea7f2e99bfbcb (sqlalchemy)

- Upstream repository: https://github.com/sqlalchemy/sqlalchemy
- Pinned commit: `6e870776cbf298b541877af9b6caf73bc86b379e` (the `python-calibration` manifest pin)
- Upstream file: `lib/sqlalchemy/dialects/oracle/base.py`
- Licence: MIT (permissive; verified against the upstream licence file at the pinned commit)
- `before/dialects/oracle/base.py` is the upstream file unchanged; `after/` is the same file modified by Claude
  Opus; cleanup only (smallest behaviour-preserving cleanup that takes the unit out of triage
  routing; public names unchanged, checked by `scripts/aposd-contrast-fixes.ts verify`).
- Only that single file is committed per side; the harness and triage need nothing else for an
  exception-density module.
- Research use only; no model ran in the build.

## Upstream licence text (copied verbatim from LICENSE)

```text
Copyright 2005-2026 SQLAlchemy authors and contributors <see AUTHORS file>.

Permission is hereby granted, free of charge, to any person obtaining a copy of
this software and associated documentation files (the "Software"), to deal in
the Software without restriction, including without limitation the rights to
use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies
of the Software, and to permit persons to whom the Software is furnished to do
so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
