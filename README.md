# MCP Retry Lab

**The booking went through. The reply never reached the caller. What happens when the agent tries again?**

[Replay the two attempts](https://mekala27-45.github.io/mcp-retry-lab/) · [Inspect the recording](docs/results.json) · [Read the Python tests](tests/test_retry.py)

A successful response can hide a duplicate write. This lab sends the same booking intent twice over MCP stdio and checks the committed rows through a separate database connection. Both attempts use key `trip-42` and slot `10:00`. The JSON-RPC request IDs change from 2 to 3.

| SQLite fixture | First result | Retry result | Rows after retry |
| --- | --- | --- | ---: |
| No key enforcement | B001 | B002 | 2 |
| Unique key and payload check | B001 | B001 | 1 |

A third guarded call reuses the key for 11:00. The server rejects it and leaves the original row intact. The [browser replay](https://mekala27-45.github.io/mcp-retry-lab/) reads the recorded run. The command below generates fresh results.

## Try the incident exercise

Select **Predict the outcome** in the replay. Answer three questions about committed bookings, visible replies and the final database state. Inspect the saved rows after the last answer, then switch to the caller inbox to see why counting replies misses a duplicate. The exercise uses the recorded fixture and keeps the score in memory.

## Run the experiment

Use Python 3.11+ with SQLite 3.35+ and Git. The default demo runs offline after installation and needs no API keys.

```sh
python -m pip install git+https://github.com/mekala27-45/mcp-retry-lab.git
mcp-retry-lab demo
mcp-retry-lab demo --json
```

The demo exits successfully when it detects the duplicate in the control, the protected retry returns the original ID with exactly one row, and the changed payload fails. A failing invariant returns a nonzero status.

## Check a tool you own

Adapt the two callbacks to an isolated test fixture. This example can run as written.

```python
from mcp_retry_lab import check_retry

bookings = {}

def reserve(key, slot):
    if key in bookings and bookings[key][1] != slot:
        raise ValueError("Same key, different slot")
    return bookings.setdefault(key, ("B001", slot))[0]

report = check_retry(
    reserve,
    lambda: int("visit-47" in bookings),
    key="visit-47",
    slot="10:00",
)
if not report.passed:
    raise SystemExit(f"Unsafe retry: {report}")
```

The probe **performs two calls**. Use a disposable test database and a fresh key. Count persisted side effects for that intent, independently of the response. Unrelated traffic can inflate an unfiltered count. A cache that hides a second insert can make a check based solely on IDs look healthy. The probe rejects a nonempty initial count and propagates callback failures.

## How the experiment works

```mermaid
sequenceDiagram
    participant P as Test client
    participant S as MCP booking tool
    participant D as SQLite
    P->>S: Initialize and list tools
    P->>S: Call 2 with trip-42
    S->>D: Commit booking
    S-->>P: First ID held by test observer
    P->>D: Count committed rows
    P->>S: Call 3 with trip-42
    S->>D: Insert or recover previous booking
    S-->>P: Retry ID
    P->>D: Compare rows and IDs
```

The observer records the first reply and withholds it from the retry path. This models a lost acknowledgement deterministically. There is no network outage or timing benchmark. The fixture implements the initialize, list and call operations needed for this experiment. It runs without a model.

The guarded store uses a unique request key and checks the original slot when an insert conflicts. The PostgreSQL tests use separate connections under READ COMMITTED. This covers concurrent callers sharing one intent. Preventing different customers from reserving the same slot is a separate constraint. The lab also assumes writes are visible immediately. It cannot establish exactly-once delivery for external side effects.

## Reproduce the checks

```sh
python -m pip install -e .
python -m unittest discover -s tests -v
node --test web-tests/replay.test.mjs
```

For an independent protocol check, install `python -m pip install mcp==1.30.0` before running the tests. The [SDK test](tests/test_mcp_sdk.py) starts each server through the MCP Python client, lists the tool, calls it twice, and opens the database separately to verify the writes. It also checks the conflict response. The SDK is optional for normal use.

For PostgreSQL, install `python -m pip install -e ".[postgres]"` and set `MCP_RETRY_LAB_TEST_DSN` to a disposable test database with permission to create schemas. Each test creates and removes its own randomly named schema. With no DSN these tests skip. The [CI workflow](.github/workflows/verify.yml) runs both backends and checks the replay against the installed wheel.

## Background

A [Toolbox contribution](https://github.com/googleapis/mcp-toolbox-sdk-python/pull/847) dealt with sharing a retry when a handshake fails. Here the failure comes *after* a write. [Frontdesk](https://github.com/mekala27-45/frontdesk) explores competing booking requests. [Trajectory](https://github.com/mekala27-45/trajectory) compares agent outcomes. This standalone lab asks what a retry actually changed in storage.

[Apache License 2.0](LICENSE) · [Changes](CHANGELOG.md)
