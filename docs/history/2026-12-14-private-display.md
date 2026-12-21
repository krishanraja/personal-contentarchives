# Closeout note, 2026-12-14: private display

> **Historical.** Archived 2026-12-21. Not current guidance.
> Replaced by: [`NOW.md`](../../NOW.md) and [`web/DISPLAY.md`](../../web/DISPLAY.md).
> Reason: the closeout fold refused its North Star check line; its open items are in `NOW.md`.

Status: Stage 13 adds the owner-curated private display album, separate reader and scoped revocation. 121 tests, type checking, production build, the three desktop checks and the complete 24-file PostgreSQL migration sequence passed. Migration 0023 is applied with both client roles denied. A time-limited grant is configured with zero approved items. This release branch skips automatic previews to keep production resources out of testing.
Next: Verify the production routes and owner controls after release. Approve individual stills privately and renew or revoke the grant before expiry.
North Star check (2026-12-14): U4, unmeasured. Private viewing uses the existing verified library. No ingestion counts changed.
