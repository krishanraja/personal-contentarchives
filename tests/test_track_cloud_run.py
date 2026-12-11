r"""The repository could not show whether its own nightly writer had run.

    python tests\test_track_cloud_run.py

WHY THIS EXISTS

`stages/13_app/cloud_enrich.py` writes a receipt into the cloud index's
`snapshots` table at the end of every run (kind 'drive-sync': counts, dollars
spent, errors). Nothing brought that receipt back, so NOW.md could only say
that whether a scheduled run had completed was "unverified from the code".
`tools/track.py` now reads the newest receipt into STATE.json as `cloud_run`.

WHAT IS PINNED

  1. NO KEYS IS "NOT CHECKED", NEVER ZEROS. A run nobody read is not a run that
     did nothing.
  2. ONLY THE ARCHIVE'S OWN PAIR IS USED. The generic SUPABASE_ names can hold
     another venture's project on the library machine (stages/13_app/cloud.py),
     so they alone never trigger a read.
  3. A FAILED READ IS "NOT CHECKED", with the error's type and nothing else.
  4. NO RECEIPT AT ALL SAYS SO, distinct from a read that failed.
  5. ONLY NUMBERS LEAVE THE DATABASE: a field holding words is dropped, a
     boolean is not a count, and a field the receipt lacks says so in words.
  6. A COUNTER THE RECEIPT LEAVES OUT IS A READ ZERO. cloud_enrich builds the
     receipt from a collections.Counter, which drops any key never incremented,
     so a quiet night has no "added" key. That is 0, not "not in receipt".
"""

import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(HERE)
sys.path.insert(0, os.path.join(REPO, "tools"))

import track as T                                                # noqa: E402

FAILURES = []


def check(name, got, want):
    ok = got == want
    print("  {:<64} {}".format(name[:64], "ok" if ok else "FAIL: got {!r}, want {!r}".format(got, want)))
    if not ok:
        FAILURES.append(name)


KEYS = {"ARCHIVES_SUPABASE_URL": "https://example.invalid",
        "ARCHIVES_SUPABASE_SERVICE_ROLE_KEY": "placeholder"}


def never(url, key):
    raise AssertionError("no read may happen without the archive's own pair")


print("1. no keys is not checked, never zeros")
r = T.cloud_run(env={}, fetch=never)
check("status is not checked", r["status"], T.NOT_CHECKED)
check("no count is invented", any(k in r for k in T.CLOUD_RUN_FIELDS), False)

print()
print("2. the generic SUPABASE_ pair alone never triggers a read")
r = T.cloud_run(env={"SUPABASE_URL": "https://other.invalid",
                     "SUPABASE_SERVICE_ROLE_KEY": "placeholder"}, fetch=never)
check("status is not checked", r["status"], T.NOT_CHECKED)
r = T.cloud_run(env={"ARCHIVES_SUPABASE_URL": "https://example.invalid"}, fetch=never)
check("one ARCHIVES_ name without the other is not checked", r["status"], T.NOT_CHECKED)

print()
print("3. a failed read is not checked, with the error's type only")


def broken(url, key):
    raise RuntimeError("GET /rest/v1/snapshots -> 401 secret detail")


r = T.cloud_run(env=KEYS, fetch=broken)
check("status is not checked", r["status"], T.NOT_CHECKED)
check("the error's text is not carried", "secret detail" in r["why"], False)
check("the error's type is named", r["why"].endswith("RuntimeError"), True)

print()
print("4. no receipt at all says so")
r = T.cloud_run(env=KEYS, fetch=lambda u, k: [])
check("status is no receipt", r["status"], "no receipt")

print()
print("5. only numbers leave the database")
row = {"at": "2026-11-28T03:12:44.123+00:00",
       "counts": {"listed": 85480, "added": 12, "held": 3, "spent_usd": 0.4213,
                  "errors": 0, "seconds": 1820, "replaced": 1,
                  "duplicates": True, "personal_listed": "a folder name"}}
r = T.cloud_run(env=KEYS, fetch=lambda u, k: [row])
check("status is read", r["status"], "read")
check("the date is the day only", r["date"], "2026-11-28")
check("a count is carried", r["added"], 12)
check("dollars are carried", r["spent_usd"], 0.4213)
check("zero errors is a real zero, read", r["errors"], 0)
check("a field holding words is dropped", r["personal_listed"], T.NOT_IN_RECEIPT)
check("a boolean is not a count", r["duplicates"], T.NOT_IN_RECEIPT)
check("an integer counter is carried", r["replaced"], 1)
check("a field the receipt lacks says so", r["capture_share_pct"], T.NOT_IN_RECEIPT)
check("nothing but the named fields", set(r) - {"status", "date"} <= set(T.CLOUD_RUN_FIELDS), True)
check("every value is a number or a fixed phrase",
      all(isinstance(v, (int, float)) or v in (T.NOT_IN_RECEIPT, "read", "2026-11-28")
          for v in r.values()), True)

print()
print("6. a counter the receipt leaves out is a read zero")
quiet = {"at": "2026-11-29T03:10:00+00:00",
         "counts": {"listed": 85480, "spent_usd": 0.0, "seconds": 640, "errors": 0}}
r = T.cloud_run(env=KEYS, fetch=lambda u, k: [quiet])
check("no 'added' key is 0", r["added"], 0)
check("no 'held' key is 0", r["held"], 0)
check("no 'replaced' key is 0", r["replaced"], 0)
check("no 'duplicates' key is 0", r["duplicates"], 0)
check("personal_listed absent stays not in receipt", r["personal_listed"], T.NOT_IN_RECEIPT)
check("capture_window_total absent stays not in receipt", r["capture_window_total"], T.NOT_IN_RECEIPT)

print()
if FAILURES:
    print("{} FAILED: {}".format(len(FAILURES), ", ".join(FAILURES)))
    sys.exit(1)
print("all checks passed")
sys.exit(0)
