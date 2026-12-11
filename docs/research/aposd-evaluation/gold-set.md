# APOSD gold set: sampling and labelling

Research only. Nothing here feeds `trellis audit` or scoring, and no model is involved.

## Draw the label file

```bash
bun scripts/aposd-gold-sample.ts --prepared-root <dir with the 12 pinned checkouts> \
  --seed trellis-aposd-gold-1 --labels labels.json --key key.json
```

- Checkouts are the 12 repos in `corpus/python-calibration/manifest.json`, one directory per repo id.
- Per finding kind: up to 30 flagged and 20 unflagged units, drawn by seeded hash (same seed, same sample).
- 4 repositories are held out, chosen by the seed. Each kind and stratum gets a proportional held-out quota.
- Kinds with too few flagged units are listed as shortfalls in `key.json`, not an error.

## Label file format (`labels.json`)

Each item has `blindId`, `kind`, `question`, `repository`, `path`, `startLine`, `endLine`, `excerpt`, `label` and `note`.
Set `label` to `"yes"`, `"no"` or `"unsure"`; "yes" always means the finding would be correct. The file does not say
whether Trellis flagged the item. `key.json` holds that, and which items are held out. Do not open it while labelling.
