Status: The Stage 13 slideshow reader can require a named person in each approved, visible photo. Groups qualify. Both the list and the image check current tags. A second check after fetching bytes catches the last name being removed. No names are returned by the filter. Existing readers can omit the header. No schema changes.
Checks: All 123 web tests, type checking, the production build, stage contracts and the in-memory PostgreSQL handler check passed. The SQL check used synthetic photo tags and bytes. No live photo or account was used.
Next: Release the reader before the requesting Home client and verify both response headers with the scoped connection.
North Star check (2026-12-15): holds.
Metric: U4, unmeasured. Named photos in the verified library can now be selected for private display. This did not measure or change ingestion.
