Status: A display picture now runs the full people rules once, after its bytes arrive and before any are sent, instead of twice. A refused photo may be opened inside the server but is never sent. Time per picture after release is not measured yet.
Next: Add the live migrations of 2026-12-21 (`display_album_confirmed_people_rules`, `display_people_single_pass_matching`) to `web/supabase/migrations/`; without them a rebuild from this repository would lose the per-album people rules.
Changed: The people rules average 1.2 s on the live library, so checking twice made each display picture take about 3 s. The list, at about 3 s, still needs a database change.
North Star check (2026-12-27): holds.
