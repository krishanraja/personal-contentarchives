# How a new capture reaches the library

Status: proposed. Every route below waits on Krish to pick one; none is set up.

The North Star's first half (`docs/NORTH_STAR.md`) is that every new photo and
video Krish takes lands in the library on its own within a week, with nothing to
remember. The back half of that journey already exists: a file that reaches the
library's Personal folder on Drive is read every night with no computer on. The
front half, from the phone's camera to that folder, has no route yet. This page
says what each half does today and what a route has to do.

## The back half: what already happens every night

- **Where the writer looks.** `stages/13_app/cloud_enrich.py` lists the library's
  Personal folder on Drive (`PERSONAL_PREFIX`, `Media/Personal`, beside Communal)
  through the app's read-only service account. The folder's id lives in the
  database (`sync_state`, key `personal_folder`, migration 0010), never in this
  repository. Every image or video under it, at any depth, is listed.
- **When.** `.github/workflows/archives-enrich.yml`, every night at 01:17 UTC,
  up to 20,000 Personal files a run (`PERSONAL_PER_RUN`).
- **What it does with a new file.** `personal_scan` looks at each file once
  (faces only, nothing spent), `personal_times` records when it was taken (the
  camera's clock as Drive read it, else a timestamp in the file name), and
  `personal_wanted` sends the ones that qualify through the same passes and
  nudity rule as every other file. Whether a Personal photograph shows in the
  app is decided after grouping (`personal_show`, learning 78).
- **What it leaves behind.** A receipt in the cloud index's `snapshots` table
  (kind `drive-sync`), which `tools/track.py` now reads back into `STATE.json`
  as `cloud_run`, numbers only, or "not checked" when the archive's keys are not
  set in that shell.

So the one question a route must answer is: how does a new file get into that
folder within a few days of being taken, without Krish doing anything?

## The front half: routes, all proposed

Which phone or phones Krish takes pictures on is not recorded here. He says,
and that decides which of these is even possible.

| route | what Krish sets up once | how it would land | open questions |
|---|---|---|---|
| **A. A folder sync app on the phone** (an Android app that uploads the camera folder to a chosen Drive folder) | install it, sign in with his own Google account, point the camera folder at a dated folder under Personal, set it to upload only (never delete on either side), on Wi-Fi | each new file uploads within hours of being taken; the next night's run lists it | it is a third-party app with access to his Drive, which is a permission only he grants; Android only; the app's behaviour on a full phone or a renamed file is untested here |
| **B. The phone's own backup, then a copy into the folder** (Google Photos or iCloud backup, then something that copies the week's new files into Personal) | backup on the phone, plus whatever does the copy | as fast as the copy runs | a reader of a whole photo library is the hard part: Google narrowed its Photos Library API in 2025 so an app reads only what it uploaded itself, which rules out a quiet nightly copy; check this before building on it |
| **C. The library machine** (phone plugged in or synced to the PC, then `stages/02_ingest/ingest_tree.py` and the mirror to Drive) | the fortnightly ingest armed (ROADMAP A3), a habit of plugging in | only when the PC runs and the phone has been connected | needs remembering, which the North Star rules out; kept as the fallback, not the route |
| **D. A scheduled export** (Google Takeout on a schedule) | the schedule | every two months at best | too slow for seven days; listed so nobody spends a session on it |

Two things any route must respect, whichever is picked:

- **Upload only.** Nothing that carries files may delete on the phone or on
  Drive. The library's rule holds: "A path is never sufficient grounds to delete."
- **The PC-side checks are skipped.** A file that lands on Drive directly has
  not been through `ingest_tree.py` (content dedupe, the no-reingest list). The
  nightly writer matches files by Drive's md5, so a copy of a file the library
  already holds is held as a duplicate, but a file on the no-reingest list (`PURGED-HASHES.csv`, on the library machine)
  would not be refused at the door. Whether that list should also be read in
  the cloud is a question for Krish before a route goes live.

## How the 7-day share would be measured

The proposed receipt counts (fix log F227, not built yet) are three numbers in
the same `drive-sync` receipt: of the Personal files whose camera time falls
between 7 and 14 days before the run (`capture_window_total`), how many reached
Drive within 7 days of being taken (`capture_within_7d`), and the share
(`capture_share_pct`). `tools/track.py` already names all three and writes
"not in receipt" until they exist, never a zero.

One limit, said now so it is not found later: this counts only files that
reached the folder at all. A phone with no route sends nothing, and nothing is
not a late file. Until a route is live, the share measures the route, not the
camera, and the North Star stays unmeasured (U4) rather than reading as 100%.

## What waits on Krish

- Which phone or phones, and which route (A, B or another).
- Granting the chosen app access to his Drive, if he picks A.
- Whether the no-reingest list should be read in the cloud before a direct
  upload is indexed.
