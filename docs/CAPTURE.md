# How a new capture reaches the library

Status: route A is chosen; the phone is not set up yet.

Ruling (Krish, 2026-12-21): "Go with route A for the photo archive".

The landing folder and the nightly count are built. What is left is the
one-time set-up on the phone, below, which only Krish can do.

The North Star's first half (`docs/NORTH_STAR.md`) is that every new photo and
video Krish takes lands in the library on its own within a week, with nothing to
remember. The back half of that journey already exists: a file that reaches the
library's Personal folder on Drive is read every night with no computer on. The
front half, from the phone's camera to that folder, is route A. This page
says what each half does and how to set the phone up.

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

## Setting up the phone (route A, once)

The app is **FolderSync** (Android; the free version). Its documentation gives
no file-size limit, where the other app compared, Autosync for Google Drive,
stops free uploads at 20 MB, which most videos pass. Checked on 2026-12-21
against the app's own help pages; nothing has been tried on the phone, and menu
names can differ by version.

1. Install FolderSync from the Play Store. On its Permissions screen allow
   device storage, "Manage all files" and "Media location" (without the last,
   photographs may arrive with no place), and exempt it from battery
   optimisation.
2. On a Samsung: Settings > Battery and device care > Battery > Background usage
   limits > Never sleeping apps > add FolderSync.
3. Add a Google Drive account and sign in with the account that owns the
   library. Expect it to ask for all of Drive, not one folder.
4. Create a folder pair, "To right folder". Left: the phone's `DCIM/Camera`.
   Right: Drive, the library's `Media/Personal/Phone`. Leave encryption off.
5. Schedule it hourly, Wi-Fi only. Do not sync yet.
6. In the pair's settings: "Sync deletions" off, "Move files to target folder"
   off (that one deletes the phone's originals), "Overwrite old files" never.
   Under Filters, exclude files older than **7 September 2026**. Add no other
   filter: the app's include filters combine as "any", so one more would let
   old photographs through.
7. Tap Analyze and look at the preview: nothing to delete, nothing older than
   the date. Then sync.

Why 7 September 2026: the newest Personal photograph in the library was taken on
6 September, so this fills the gap since the last import and sends nothing the
library already holds. The filter reads when a file was last changed, so an old
photograph edited since can still go up.

Why one folder with no year in its name: nothing has to be changed in January.
The nightly writer takes the year from the camera's clock, or from the file name
for a video.

**Working when** one new photograph appears in that folder on its own and the
next receipt lists it. Check that first one still has its place.

## The routes that were compared

| route | what Krish sets up once | how it would land | open questions |
|---|---|---|---|
| **A. A folder sync app on the phone, chosen 2026-12-21** (an Android app that uploads the camera folder to a chosen Drive folder) | install it, sign in with his own Google account, point the camera folder at `Phone` under Personal, set it to upload only (never delete on either side), on Wi-Fi | each new file uploads within hours of being taken; the next night's run lists it | it is a third-party app with access to his Drive, which is a permission only he grants; Android only; the app's behaviour on a full phone or a renamed file is untested here |
| **B. The phone's own backup, then a copy into the folder** (Google Photos or iCloud backup, then something that copies the week's new files into Personal) | backup on the phone, plus whatever does the copy | as fast as the copy runs | a reader of a whole photo library is the hard part: Google narrowed its Photos Library API in 2025 so an app reads only what it uploaded itself, which rules out a quiet nightly copy; check this before building on it |
| **C. The library machine** (phone plugged in or synced to the PC, then `stages/02_ingest/ingest_tree.py` and the mirror to Drive) | the fortnightly ingest armed (ROADMAP A3), a habit of plugging in | only when the PC runs and the phone has been connected | needs remembering, which the North Star rules out; kept as the fallback, not the route |
| **D. A scheduled export** (Google Takeout on a schedule) | the schedule | every two months at best | too slow for seven days; listed so nobody spends a session on it |

Two things the route must respect:

- **Upload only.** Nothing that carries files may delete on the phone or on
  Drive. The library's rule holds: "A path is never sufficient grounds to delete."
- **The PC-side checks are skipped.** A file that lands on Drive directly has
  not been through `ingest_tree.py` (content dedupe, the no-reingest list). The
  nightly writer matches files by Drive's md5, so a copy of a file the library
  already holds is held as a duplicate, but a file on the no-reingest list (`PURGED-HASHES.csv`, on the library machine)
  would not be refused at the door. The start date above is what keeps those
  out: what was purged came from the older imports. Reading the list in the
  cloud is therefore not needed for this route; it would be if the start date
  were ever moved back.

- **Drive holds the only library copy at first.** No tool brings a file from Drive
  back to the library machine, so a phone photograph has its second copy on the
  phone until an ingest picks it up. Clearing the phone before then leaves one.

## How the 7-day share would be measured

Three numbers in the same `drive-sync` receipt (`capture_counts` in
`stages/13_app/cloud_enrich.py`): of the Personal files taken between 7 and 14
days before the run (`capture_window_total`), how many were on Drive within 7
days of being taken (`capture_within_7d`), and the share (`capture_share_pct`).
The share is left out, never 0% or 100%, when nothing was taken in the window.
A file with no exact moment is left out of all three. The camera's clock has no
time zone and is read as UTC, so a photograph can be out by a few hours. `tools/track.py`
reads all three and says "not in receipt" for any that is missing.

One limit, said now so it is not found later: this counts only files that
reached the folder at all. A phone with no route sends nothing, and nothing is
not a late file. Read the share beside `capture_window_total`: a week with
photographs on the phone and a total of 0 means the route has stopped. So the
writer also watches the landing folder itself: once the phone has sent anything,
seven days with nothing new end that night's run red, which GitHub mails, and
again each week it stays quiet (`phone_quiet_days` in the receipt, `phone_alarm`
in `stages/13_app/cloud_enrich.py`). A week with no photographs taken looks the
same; that is the one false alarm. Until the
phone is set up the North Star stays unmeasured (U4) rather than reading as 100%.
In the first two weeks the share also counts the September to December photographs
sent late, so it means something from the third week.

## What waits on Krish

- The set-up above, on the phone, including the app's access to his Drive. The
  steps are for Android; the archive's own files point to a Samsung. An iPhone
  needs a different route.
