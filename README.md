# defense-logistics

Logistics reports are messy. People radio in stock counts, drivers say they dropped off one
number, receivers count a different one, and someone always sends a correction at 1600. This
project takes those raw reports and turns them into one graph of the supply network: which
sites exist, what moved between them, and what each site says it has.

## What's here

- `graph_builder.py` — the V1 graph builder. Three LLM "agents" (Scout, Receiver, Auditor)
  each read the same report and pull out sites, transfers, and stock counts. Anything 2 of
  the 3 agree on gets kept. That's it, no fancy weighting yet.
- `ui/` — the dashboard (Next.js, same layout as the ORB app). Upload reports or pick a demo,
  watch the three agents run, see the graph get drawn and what got dropped.
- `presets.py` — the demo scenarios the dashboard lists under "try a demo".
- `tests/` — one example report that works, a two-file version of a similar day, an ammo report
  with three reporter disagreements, a three-file medical day across seven sites, and one report
  that breaks the builder on purpose.
- `world.json`, `claims.py`, `estimator.py`, `orb/` — the synthetic world and estimators from
  the earlier checkpoint. Not wired into the graph builder yet.

## Setup

```bash
pip install -r requirements.txt
cp .env.example .env        # paste your Anthropic API key in there
cd ui && npm install && cd ..
```

## Run it

```bash
cd ui && npm run dev        # http://localhost:3000
```

- **Try a demo.** The left panel lists the scenarios from `presets.py`. Each one runs its fixture
  files through the full pipeline; "view files" shows the raw input first.
- **Upload your own.** Drop any mix of `.txt .md .log`. Several files are concatenated into one
  report.
- **Watch it build.** The graph shows what each agent proposed as they finish (dashed = only one
  agent saw it), then switches to the majority-merged result. The right panel lists what each
  agent found, what got dropped and why, and every kept claim.
- **Spot disagreements.** When two kept claims give different numbers for the same thing (the
  driver loaded 60, the gate counted 58), that edge or site turns red and shows up under
  "disagreements" with both values, who said each, and the spread. Same list is in the JSON as
  `conflicts` and at the bottom of the CLI output.

Or skip the UI:

```bash
python graph_builder.py tests/fixtures/example_report.txt -o graph.json
python graph_builder.py --events a.txt b.txt      # progress as newline-delimited JSON
python presets.py --json                           # list the demo scenarios
```

## Tests

```bash
pytest tests/
```

`test_merge.py` runs offline and covers the majority merge and the conflict pass. The end-to-end
tests need an API key: `example_report.txt` should pass. `breaking_report.txt` is expected to fail (it's marked xfail).
It has site nicknames, a count split across two posts, a correction that contradicts an earlier
number, and a shipment going backwards. V1 doesn't handle any of that yet — upload it to the
dashboard to see the graph come out weird.

## What's next

- Use the graph as input to the estimators (`estimator.py`) to flag bad claims
- Handle corrections, aliases, and cycles
- Take in spreadsheets and other file types, not just text
