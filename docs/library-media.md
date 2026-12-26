# Library media

The optional cover is independent of the program and prescription history. Exercises, routines, workout templates and stable V2 session definitions each support one current image (session keys, not individual version or scheduled-workout IDs). A library item without a cover is normal. The web Library supports cover editing; Android image display is not included.

## Garage setup

Create a dedicated **private** bucket and a dedicated application key on the existing Garage instance. Grant the key read and write access to that bucket only (read includes list, write includes delete); do not enable website hosting or grant administrative/owner rights. Use the S3 API endpoint, not the Garage admin or website endpoint. Example commands, with the actual Garage CLI/container invocation for your deployment:

```sh
garage bucket create paideuo-library-media
garage key create paideuo-library-media
garage bucket allow --read --write paideuo-library-media --key paideuo-library-media
```

Set these environment variables on the **PocketBase container** using its secret management, not on the Paideuo web container or in the repository. Recreate/restart the backend container with the environment (retain existing persistent data and hooks). Use TLS for production endpoints; private CI uses HTTP.

| Variable                      | Value                                               |
| ----------------------------- | --------------------------------------------------- |
| `PAIDEUO_MEDIA_S3_ENDPOINT`   | Garage S3 API origin, e.g. `https://s3.example.com` |
| `PAIDEUO_MEDIA_S3_REGION`     | Configured Garage S3 region, usually `garage`       |
| `PAIDEUO_MEDIA_S3_BUCKET`     | Dedicated bucket, e.g. `paideuo-library-media`      |
| `PAIDEUO_MEDIA_S3_ACCESS_KEY` | Dedicated key ID                                    |
| `PAIDEUO_MEDIA_S3_SECRET_KEY` | Dedicated key secret                                |

Path-style S3 is used. Existing PocketBase file storage configuration is unchanged. Update any reverse-proxy request body limit to at least 8 MiB for MCP base64 envelopes; the bundled Nginx uses this ceiling. The backend enforces a 5 MiB decoded image limit. No configuration is necessary to deploy the migration safely: uploads/content return an unavailable error until configured, metadata and normal training operations remain accessible. An outage does not silently remove existing metadata.

## Web Library

Select a saved item in any of the four Library tabs. Choose **Add image** from its detail pane, select a local JPEG, PNG or WebP, review the preview, then save. The green square remains the placeholder for items without a cover. Existing covers have a thumbnail in the list and a compact preview with View, Replace and Remove actions in the selected detail. Removal is confirmed separately; neither media edits nor removing a cover change the item's definition or execution history. Creating or duplicating an item does not copy an image; add one after saving the new identity.

Thumbnails load when their rows become visible. The web client requests private image bytes with the current owner's authorization, builds temporary browser object URLs, releases them on replacement or unmount, and drops the media query cache when the account changes. A failed upload leaves the current cover intact. If a revision changes elsewhere, close the conflict dialog and review the refreshed cover before trying again. An unavailable media service does not block access to the Library.

## API and MCP

Authenticated HTTP routes at `/api/paideuo/library-images`:

- `GET /` (base path, no trailing slash): list active cover metadata for the current owner.
- `GET /{kind}/{id}`: get optional cover metadata, returning `image: null` if absent.
- `PUT /{kind}/{id}?expectedRevision=none`: raw JPEG, PNG or WebP bytes; replace with the current revision rather than `none` when a cover exists.
- `DELETE /{kind}/{id}?expectedRevision={revision}`: unlink the cover, leaving the owner item intact.
- `GET /{kind}/{id}/{revision}/{variant}`: read the active variant (`display` or `thumbnail`) with authorization. Use the URLs returned by the metadata response; they are not public links.

Kinds: `exercise`, `routine`, `template`, `session`. Other owners cannot discover media. Concurrent replacements/removals reject stale revisions (409); clients must refresh before retrying. Prefixes or Garage credentials are never returned. Content responses use private no-store caching and MIME sniffing protection.

MCP: `list_library_images`, `get_library_image` (programs:read); `set_library_image`, `remove_library_image` (programs:write). Writes require the same current revision, and set accepts standard base64 in `imageBase64`. Media metadata is returned via MCP; authenticated HTTP serves binary content.

## Limits and persistence

Static JPEG, PNG and WebP up to 5 MiB, at most 8192 pixels on a side and 16,777,216 pixels total. Animated PNG/WebP and non-image formats are rejected. Decode and resize within private temporary storage before uploading a display variant fitted within 1024 × 1024 and a 128 × 128 center-cropped thumbnail. Result MIME and dimensions are inspected rather than trusting the upload's declared MIME. The original is not deliberately retained as a separate stored object.

The native collection `paideuo_library_images` is not directly accessible to users; a partial unique index enforces one active revision per owner/item. Pending rows precede object writes, both objects are uploaded before swapping the active revision, and retired/pending receipts remain eligible for reclamation. The hourly cleanup retires orphaned active rows and abandoned pending rows, and deletes retired revisions after a 24-hour grace period. Failed cleanup retains the receipt for retry. Object keys are scoped by owner/revision, not by filenames or mutable titles. Do not attach a bucket lifecycle rule that deletes active objects.

Back up the SQLite database and Garage bucket together for recovery; keep the bucket private. A database-only restore cannot recover lost objects, and objects created after a restored backup may require operator reconciliation against the active database ledger. Test storage with the dedicated Garage CI workflow or a disposable bucket before enabling uploads. Production migrations do not require storage credentials and do not modify existing library or evidence records.

## Troubleshooting HTTP/MCP 503

If `list_library_images` works but `set_library_image` returns 503, the
metadata database and MCP authentication may be healthy while the image object
store is failing. REST and MCP use the same storage service. Earlier releases
masked all storage failures as "The operation failed." The current release
returns a fixed diagnostic when it can identify the cause, without returning
the raw S3 response, credentials, object keys or signed URLs.

Check the environment of the **running PocketBase container**, not the web
container or the host shell. This example prints only whether each variable is
present, not its value:

```sh
docker exec <pocketbase-container> sh -c '
  for name in BUCKET REGION ENDPOINT ACCESS_KEY SECRET_KEY; do
    var="PAIDEUO_MEDIA_S3_$name"
    if [ -n "$(printenv "$var")" ]; then
      printf "%s: present\n" "$var"
    else
      printf "%s: missing\n" "$var"
    fi
  done
'
```

- **Not configured:** supply all five variables and recreate the container with
  them; restarting an existing container does not change its environment.
- **Authentication rejected:** verify the exact Garage key and secret, Garage
  S3 region, server clock and that a reverse proxy preserves the signed Host
  and request path. Do not paste credentials or raw authorization headers.
- **Access denied / bucket not found:** check the dedicated bucket exists and
  the application key has read and write grants on it (not merely a key created
  in Garage). Use the S3 API origin without a bucket suffix.
- **TLS / connection / timeout:** verify the S3 API is reachable from the
  PocketBase container. For an internal plain HTTP endpoint, explicitly
  include `http://`; for production HTTPS, ensure the container trusts the
  certificate. Do not disable certificate verification.
- **Could not write/read:** check Garage and reverse-proxy logs for the failed
  request, including storage capacity and service availability. Do not retry
  indefinitely or switch to public storage.

After correcting the configuration, retry with the current image revision
(`none` when no cover exists). Failed writes leave the previous image active;
potentially partial objects retain a cleanup receipt. If no storage write was
attempted because configuration is missing, no receipt is created.
