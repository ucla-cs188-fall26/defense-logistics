# Disaster relief fixtures

One scenario, three input formats. Same underlying network and same planted corruption, so all three should produce the same answer through different ingest paths.

## The network

Relief kits (food, water, hygiene) moving from a regional hub through two distribution centers to four shelters, day 3 after a hurricane landfall.

```
REGIONAL_HUB
  ├── DC_NORTH ──┬── SHELTER_RIVERSIDE
  │              └── SHELTER_HILLCREST
  └── DC_SOUTH ──┬── SHELTER_BAYVIEW
                 └── SHELTER_PINEWOOD
```

| Site | Opening | True EOD |
|---|---|---|
| REGIONAL_HUB | 5000 | 2500 |
| DC_NORTH | 300 | 750 |
| DC_SOUTH | 200 | 950 |
| SHELTER_RIVERSIDE | 60 | 460 |
| SHELTER_HILLCREST | 40 | **390** |
| SHELTER_BAYVIEW | 50 | 350 |
| SHELTER_PINEWOOD | 30 | 280 |

Total conserved at 5680 both ends. Seven transfers (the hub runs to DC_SOUTH twice), each reported twice (sender and receiver), which is what creates the redundancy.

## Planted corruption

**SHELTER_HILLCREST reports EOD on-hand of 590. The true value is 390.** Hillcrest opened at 40 and received a single 350-kit shuttle, so 390 is pinned by two independent claims plus the balance equation. The 590 claim contradicts them, and its residual is 200.

Nothing else is corrupted.

## Files

**`relief_field_reports.txt`** — RECORD mode. 29 bracketed-timestamp radio and text messages. Exercises:
- entity resolution: each site appears under several names (`REGIONAL_HUB` as "the hub", "Regional Hub", "RHUB"; `DC_NORTH` as "North DC", "DC North", "North distribution center"; `DC_SOUTH` as "South DC", "DC-S")
- reader disagreement: one record gives a quantity vaguely ("roughly 400 kits dropped, did not get a clean recount") and one has no extractable quantity at all ("moved the water-damaged kits off to the side"). Those should come out with low weight, or be dropped.
- redundancy: every transfer has a driver or dispatch report and a receiver report

**`relief_distribution.csv`** — TABULAR mode. 28 rows, columns `location, reading, quantity, recorded_at, origin, destination`. Readings are `opening_on_hand` and `eod_on_hand` (node readings) and `shipment_sent` / `shipment_received` (edge readings). Tests the column-mapping agent: it has to map `reading` values onto node vs edge primitives and read `origin`/`destination` for edges.

**`relief_shipments.jsonl`** — uniform keys, so the peek should route it to TABULAR. Same 28 records with renamed fields (`node`, `kind`, `count`, `time`, `from`, `to`) plus two distractor columns (`item`, `logged_by`). Tests that the mapping agent isn't keyed to specific column names.

## Notes

- No field in any input file names the corrupted claim, and no column encodes an answer.
- `sinks` should be `"none"` for all three — kits are strictly conserved here, nothing is consumed inside the network on the day.
