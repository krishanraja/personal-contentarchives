# Private photo and video display

Stage 13 owns the display album. Migration `0023_display_albums.sql` starts empty. The index writer, classifications, face assignments and originals stay unchanged. A display grant permits reading one selection. It cannot curate it, search the archive or open an ordinary archive page.

## Owner setup

1. Test the migration on a synthetic database first. Applying it to a hosted database, changing permissions, provisioning credentials or enabling a display requires separate owner approval.
2. For an approved installation, generate 32 random bytes in a secret manager and encode as base64url without padding. Give the raw token only to the consuming **server**. In the private database create one `display_albums` row with the lowercase SHA-256 hex digest of the encoded token in `token_sha256` and an explicit short expiry in `expires_at`. Store the returned UUID as the expected album ID in the consuming server's private settings. Set the optional `DISPLAY_ALBUM_ID` on the archive server to that same UUID. If it is empty, the photo viewer stays unchanged.
3. Never put tokens, photo hashes, Drive links, owner addresses or request bodies in logs, public fixtures, analytics or screenshots. The archive uses its existing `SESSION_SECRET`, `SESSION_VERSION`, `ACCESS_ADMIN_EMAIL`, database and media settings.
4. For revocation set `revoked_at` on that album. A credential replacement requires a fresh digest and expiry. Keep the old grant disabled until a separately approved replacement is ready. To roll back the integration, revoke the grant, purge the display cache, disable its consumer and restore the previous web deployment. Unused tables can stay private and empty.

## Display editor access

Configure `DISPLAY_OWNER_EMAILS` on the server as comma-separated exact addresses. This replaces the single legacy address for display editing only. An absent setting uses the legacy owner. An empty or malformed list denies editing. Changes require a new deployment. The ordinary admin role is unchanged.

Apply migration 0026 before using a listed address without an existing viewer account. This route uses a single-use code and a separate ten-minute cookie. Only the configured display's eligible counts and batch controls are available. It creates no gallery session, viewer account or wider permission. For browsing and individual portraits use a listed address that already has gallery access. Disabled or pending accounts remain ineligible.

## Owner controls

On a trusted desktop, open `/display`. Choose **Verify owner email** if asked, or go directly to `/gate?display=1`. Enter the exact address configured as the owner. Enter the code here or open the emailed link on the same trusted computer and press **Open the display album**. Verification returns to the editor without signing out of the archive. Editing closes ten minutes after verification. Keep this session off the shared display.

A remembered name never grants access. After verification, the editor distinguishes missing configuration from an inactive grant or a temporary album error. Check the designated album and its expiry without changing permissions. After an interruption, verify again and check saved selections before repeating an action.

1. Find the picture you want. Open **About this photo** and choose **Display album**. This link appears on desktop for eligible owner sessions, on photos only.
2. Check the whole picture. A caption and date are optional. Choose **Approve for display**. The confirmation appears after the album is read back.
3. For approved portraits, **Copy portrait ID** copies only the opaque display identifier. If copying is unavailable, select the ID field and copy it manually. Paste that value in the private contact settings.
4. Open `/display` to review the album one photo at a time. Choose **Remove from display**, then **Yes, remove it**, to withdraw approval. The original stays in the archive. **Cancel** leaves the photo in place.

### One-time named selection

On the designated empty display, the owner can choose **Count named photos**. Review the count, then confirm **Approve all** only if everyone near the display may see those photographs, including group pictures. New photographs are never automatically added. A changed selection requires a fresh count and confirmation. No inferred captions or dates are copied.

The owner can review the selection, remove one picture, or withdraw the whole selection. Removal never changes an original or its name. To preserve withdrawals, bulk approval is unavailable after removal. The server checks visibility, current names and source fingerprints on every read. The ordinary 500-item manual limit remains in force outside a named selection.

To use a portrait from this selection, choose **Review photos**, then **Find photo**. Open a clear solo picture, choose **About this photo** and **Display album**, and check the image before using **Copy portrait ID**. The ID works independently of the current slideshow window. A picture that is hidden or outside the selection cannot be used. If the editor says the photo is outside the selection, choose a different portrait. It will never offer a substitute ID.

Each 20-minute interval serves up to 60 photos in a stable order, with 20 per page by default. A change to the eligible set or the interval invalidates existing cursors. The selection advances with time even if the display is offline.

Apply migration `0024_display_named_batches.sql` after 0023, with separate authorization, before releasing the server. Use the existing grant. No token, scheduler, permission expansion or new storage is required. To roll back, first withdraw the selection in the editor and confirm the album is empty. Leave the additive migration in place and restore the earlier web build. Keep the grant expiry unchanged.

### Optional videos

Apply `0025_display_named_videos.sql` after 0024 with separate authorization. Existing approvals stay photo-only. On the named photo selection, open **Photos & videos**, choose **Count named videos**, review the count and confirm **Approve videos**. Only visible, successfully reviewed MP4 and WebM videos with a current name, a source ID and a checksum qualify. Groups count. Each mixed interval adds up to six videos. The display plays them muted. The source bytes may contain audio.

Migrations 0027 and 0028 hold the per-album people rules. `display_people_rules` has one private row per album: who must never appear, and who may appear only with someone else. Those rows are never kept in this repository, so restore them after a rebuild, before showing any album. `display_eligible` and `display_video_eligible` decide every picture and clip that is sent. `display_focus_rows` (0028) gives the list the same answer with the rules worked out once. Apply 0028 before releasing the server that reads it.

**Withdraw videos** leaves the photos in place. **Withdraw selection** removes both approvals. Neither operation changes the originals. After withdrawal the corresponding bulk approval cannot be repeated. Before rolling back to a photo-only build, withdraw videos and verify the count returns to zero.

### Integration details

- Sign in afresh by the normal email flow for the configured owner. The owner session permits curation for ten minutes while the account remains enabled. A name switch or normal session refresh loses that privilege. A shared display name grants nothing.
- Offer approval only for a visible still. Never copy an automatically produced description or guess a date.
- Call `POST /api/display-album?albumId=<uuid>` with same-origin credentials, `Content-Type: application/json` and a body of `{hash, caption?, date?}`. Send the current archive photo hash privately. A caption may contain up to 120 characters and a date label up to 32. A successful result contains `{id}`. Repeating this for the same picture updates the approval in place. Omitted labels are cleared. Manual albums allow up to 500 approvals. An active one-time selection cannot accept manual additions.
- Use `GET` at the same URL to list approvals. Each entry has `id`, `hash`, `caption` and `date`. If the photo is no longer eligible, only the approval ID is populated. Show **Unavailable** and allow removal. For **Remove from display**, send same-origin `DELETE` with JSON `{id}` and refresh the list. Removing approval never deletes or hides an archive original.
- Denied access returns 404. A cross-origin write returns 403. Invalid fields, oversized requests and incorrect content types return 400, 413 and 415. Use plain text rendering for all labels.

## Server reader

Send `Authorization: Bearer <token>` and `X-Display-Album: <expected UUID>` on all routes. Validate the returned album ID as well. Use HTTPS and never forward credentials or upstream headers to the browser.

A reader can require at least one named person by sending `X-Display-People: named` on **both** requests. Check for the same response header before accepting a manifest or image. The live `photo_people` view supplies membership, including corrections. Group photos qualify. Blank names and unknown labels do not. The reader receives no extra person data. Approvals and current visibility still apply, including after loading the bytes. An empty filtered manifest is valid. Other filter values return 400. For manual albums omitting the header preserves the original display behaviour. A named selection always enforces the filter, regardless of header.

For mixed playback send both `X-Display-People: named` and `X-Display-Video: muted` when reading the manifest and video ranges. Require the echoed headers and keep playback muted. A video has `kind: "video"` and its own opaque ID. Use the ordinary image route for photos. Clients omitting video mode continue receiving photos only.

| GET route | Response |
| --- | --- |
| `/api/slideshow?limit=20&cursor=<opaque>` | JSON with `albumId`, `revision`, `items`, `nextCursor`. Omit cursor on page one. Limit defaults to 20, maximum 40. |
| `/api/slideshow/image/<id>` | A private JPEG with long side at most 1600 pixels, using the archive's rotation and resizing path. |
| `/api/slideshow/video/<id>` | A 206 response with one bounded media range. Send a single `Range: bytes=<start>-<end>` and follow the returned `Content-Range`. |

Each item contains an opaque UUID `id` and nullable `caption`, `date`, `aspectRatio`. The revision covers all currently eligible items and their turns, even beyond the page. The server rechecks the grant, explicit approval, index binding and current `photos.visible` for each image after waiting for storage and before sending any bytes. The full people rules run once, at that point: a photo they refuse may be opened inside the server, and its private resized copy kept, but it is never sent. A hidden, replaced or removed photo is not opened. The archive writer remains responsible for detecting upstream changes. No endpoint accepts a raw photo hash as a display ID.

- On 401 clear the display and all locally held photos. A 404 means the album binding or image is unavailable. Remove the affected item immediately and refresh the manifest.
- On 409 discard the stale cursor and begin a fresh manifest. A successful empty manifest clears every item. Compare revisions on synchronisation, including while paused, and invalidate the current picture, pending decodes, preloads and cache on change. Never merge across revisions.
- On 429 back off. The shared allowance is 120 reads per album per minute. On 503 treat the service as temporarily unavailable. Responses use `private, no-store`. Any consented offline storage needs a separate, short, bounded lease and local protection.

## Synthetic checks

The named display can opt into a rotating people rail. Set `DISPLAY_PRIORITY_NAMES` only on the private server as a comma-separated first-name order. A matching, authenticated named display sends `X-Display-Focus: list` or the chosen opaque ID on each list page. The server acknowledges with `X-Display-Focus: list`. Only the configured album can get this response. It includes up to 18 first names present in the live approved selection. Unlisted names need at least two appearances. No individual media tags, counts, addresses or source links are returned. A selected first name prioritises roughly two in three places where there is enough variety. People who share a first name share a button. The tablet clears its choice at London midnight. Remove the variable and redeploy to turn this feature off. With this header the whole rotation fits into one response of up to 60 photos and six videos. The old manifest still works without this header.

Run `npm test`, `npm run typecheck` and `npm run build` in `web/`. To repeat the isolated SQL and handler check, make a local copy of `@electric-sql/pglite` 0.5.8 available via the optional test-only `DISPLAY_TEST_PGLITE` module path and run `node --import tsx scripts/check-display.cjs`. It applies 0023, 0024 and 0025 twice, then 0027 and 0028, in memory on a minimal schema, substitutes synthetic bytes and never uses a live database. With `CHROME_PATH` set to a local Chromium executable, `node scripts/check-display-ui.cjs` renders the actual editor with an in-memory test image and intercepted routes, exercises independent photo and video approvals, portrait ID copying, cancellation, withdrawal and expiry, and checks fit at three desktop sizes. The full pgvector migration sequence and browser flows in [README](README.md) remain additional checks.
