# Private case exchange

This optional Cloudflare Worker stores reviewed [execution bundles](../../docs/case-cli.md)
in a dedicated private R2 bucket. It never runs them. Every token holder can
create bundles and read any known ID. Use a separate deployment per trust group.
Bundles include the actual inputs and may contain a script. Share only synthetic
or explicitly cleared contents.

## Check locally

From the repository root, run the in-memory bucket tests. The optional
[Wrangler](https://github.com/cloudflare/workers-sdk/releases/tag/wrangler@4.177.0)
dry run checks packaging without deploying.

```sh
node --test testbench/shared-cases.test.ts
cd services/cases
pnpm dlx wrangler@4.177.0 deploy --dry-run
```

## Operator setup

- Bind `CASES` to a new private bucket as in [wrangler.jsonc](wrangler.jsonc).
  Keep public bucket access and shared caching disabled. Configure an
  [R2 lifecycle rule](https://developers.cloudflare.com/r2/buckets/object-lifecycles/)
  to expire `cases/` objects after seven days or your chosen retention period.
  Deletion is asynchronous.
- Set `CASE_TOKEN` as a [Worker secret](https://developers.cloudflare.com/workers/configuration/secrets/)
  containing 32 random bytes encoded as 64 lowercase hex characters.
  Keep it out of source, browser code, URLs and logs. Rotate it when access
  changes. Use HTTPS and set request limits appropriate to your group.
- Each `PUT /cases/<id>` creates one object (`201`, or `409` if present).
  `GET` returns the exact JSON. Both directions check the 128 KiB limit,
  canonical encoding, input hashes and bundle ID with the shared parser.
  There is no listing, deletion or cross-origin browser API.

## Exchange a reviewed case

Have a secret manager prepare a private file outside the checkout (mode
`0600`) with one line, `Authorization: Bearer <secret>`. Replace the example
host with your trusted endpoint. Run each command separately and stop on error.
Upload the original export without reformatting it.

```sh
auth=/private/path/cases.header
id=$(jq -er '.id | select(type == "string" and test("^[a-f0-9]{64}$"))' failure.json)
url="https://cases.invalid/cases/$id"
curl -q --proto '=https' --fail --silent --show-error --header "@$auth" \
  --header 'Content-Type: application/json' --upload-file failure.json "$url"
```

Share just the ID with an authorized reviewer. To retrieve that ID into a
fresh private file, use the same trusted host and your own header file.

```sh
umask 077
curl -q --proto '=https' --fail --silent --show-error --header "@$auth" \
  --no-clobber --output "$id.json" "$url"
```

Use **Bundles… → Inspect bundle** and compare the ID with the one you
received. Confirm the sender separately and review every file before running.
