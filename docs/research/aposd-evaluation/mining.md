# Mining positives for shallow-module and exception-density

Research only: nothing here feeds `trellis audit` or scoring. After the two detectors were
tightened until they flagged almost nothing, we have no real positive examples to design better
rules against. This sampler draws candidates the current rules ignore, for human or model labelling.

Run:

    bun scripts/aposd-mine-positives.ts --prepared-root /tmp/prep --seed <text> \
      --labels labels.json --key key.json

Core: `src/research/gold-mining.ts` (tests beside it). Output formats are the gold-set
`labelFileSchema` and a `keyFileSchema` superset (`mineKeyFileSchema`, items add `stratum`).
The key's `holdout` flag comes only from `holdoutRepositories` in `data/key-v2.json`.
Blind ids are `sha256(seed, id)[:16]`, order is shuffled, and the label file carries no stratum,
flagged state or holdout. Candidate ids are `repository:path:startLine:kind`.

## Shallow module

Candidates: every top-level public class that is a depth unit (`depthUnits`) with interface cost
>= 8 and body > 0, regardless of the current rule (base classes, subclassing and method counts
are not filtered). Suspect = lowest 20% by ratio (body over interface cost) within each scope;
other = the rest. Excerpt: header (public methods, required/optional parameters, attributes,
body sloc) plus the full class with numbered lines, cut at 90 lines with an omitted-line note.

## Exception density

Candidates: production modules with at least 2 try statements. Broad handler = bare, `Exception`,
`BaseException`, or a body of `pass`, `continue` or `return <constant>`. Suspect = top 25% by
broad-handler count (ties by try count) among modules with at least one broad handler; other =
the rest. Excerpt: header (try count, broad handler count, module sloc), then each try statement
(16 lines max each, 70 lines total) with elision notes.

## Sampling

Per kind: 40 suspect and 20 other, seeded, round-robin across repositories with at most 6 per
repository per stratum. A pool the cap cannot fill is reported as a shortfall in the key.

Run `trellis-aposd-mine-1` (12 repositories, 1100 candidates): shallow-module 40 suspect and 20
other; exception-density 36 of 40 suspect (only 52 suspects, spread unevenly so the cap binds)
and 20 other.
