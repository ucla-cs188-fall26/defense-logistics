# System name: CrossCheck

Logistics reports are messy. People radio in stock counts, drivers say they dropped off one
number, receivers count a different one, and someone always sends a correction at 1600. This
project takes those raw reports and turns them into one graph of the supply network: which
sites exist, what moved between them, and what each site says it has.

<img src="docs/img/CrossCheck — Logo.png" alt="CrossCheck logo" width="200">

## What's here

- `graph_builder.py` — the V1 graph builder. Three LLM "agents" (Scout, Receiver, Auditor)
  each read the same report and pull out sites, transfers, and stock counts (tagged opening,
  closing, or other). Anything 2 of the 3 agree on gets kept, then goes through the L1 check.
- `orb/compile.py`, `orb/run_graph.py`, `orb/decode.py` — ORB's L1 estimator, ported over:
  builds the conservation system, solves the weighted-L1 program, and reports how many bad
  reports the graph can survive (`correctable_k`). `orb/estimate.py` runs it on the builder's
  graph.
- `ui/` — the dashboard (Next.js, same layout as the ORB app). Upload reports or pick a demo,
  watch the three agents run, see the graph get drawn and what got dropped.
- `presets.py` — the demo scenarios the dashboard lists under "try a demo".
- `tests/` — one example report that works, a two-file version of a similar day, an ammo report
  with three reporter disagreements, a three-file medical day across seven sites, and one report
  that breaks the builder on purpose.
- `world.json`, `claims.py`, `estimator.py`, `orb/supply_world.py` — the synthetic world and
  tree-only estimators from the earlier checkpoint.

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

### The L1 check

A disagreement only says two numbers differ. The L1 check (in the JSON as `estimate`, at the
bottom of the CLI output, not drawn in the dashboard yet) uses conservation to say which one
can't be right: what a site opened with, plus what came in, minus what went out, is what it
should have. It finds the state that needs the smallest total correction to the reports, which
pins the blame on a few reports instead of spreading it across all of them.

- **flagged** claims can't be right given the rest of the network. In the medical demo, DEPOT
  opened at 300 and closed at 120 after sending 80 and 60, so 40 kits left for BASE_C. Two
  reports say 40 and two say 38, and the depot's own books break the tie: the 38 is flagged.
- **ambiguous** groups are ties the reports can't settle, like the driver's 60 against the
  gate's 58 with nothing else to go on. Those claims aren't blamed, and the affected quantities
  come back as a `[low, high]` range instead of a guess.
- Opening counts are the starting stock, not claims. A site with no opening count starts at an
  unknown amount that can't be negative. Two reporters who agree outweigh one who doesn't.
- Counts are exact, so being off by more than 0.5 gets flagged (ORB used 5 because its
  synthetic data had noise). `correctable_k` is the worst-case guarantee from ORB: how many
  wrong reports the graph can always survive.

Or skip the UI:

```bash
python graph_builder.py tests/fixtures/example_report.txt -o graph.json
python graph_builder.py --events a.txt b.txt      # progress as newline-delimited JSON
python -m orb.estimate graph.json                  # re-run the L1 check on a saved graph
python presets.py --json                           # list the demo scenarios
```

## Tests

```bash
pytest tests/
```

`test_merge.py` runs offline and covers the majority merge and the conflict pass. `test_estimate.py`
covers the L1 check on hand-built versions of the demo reports, and `test_compile.py` is ORB's own
estimator suite on its toy networks (`tests/fixtures/l1/`); both run offline. The end-to-end
tests need an API key: `example_report.txt` should pass. `breaking_report.txt` is expected to fail (it's marked xfail).
It has site nicknames, a count split across two posts, a correction that contradicts an earlier
number, and a shipment going backwards. V1 doesn't handle any of that yet — upload it to the
dashboard to see the graph come out weird.

## What's next

- Show the L1 check in the dashboard (flagged vs. can't-tell claims, ranges on the graph)
- Handle corrections, aliases, and cycles
- Take in spreadsheets and other file types, not just text
