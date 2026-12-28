# Optional static preview

The [Dispatch comparison](../../examples/ratatui/README.md) runs locally.
Cloudflare [static assets](https://developers.cloudflare.com/workers/static-assets/)
can deliver the same files at the root of a dedicated origin. No Worker
script, container, account token, server shell or storage binding is needed
to run the app. Anyone with access to that origin can download both binaries.

## Check packaging

In the development shell, install the locked JS dependencies, then run
these commands from the repository root in a clean checkout.

```sh
export PATH="$(nix-build --no-out-link nix/ratatui.nix)/bin:$PATH"
pnpm package:preview
pnpm dlx wrangler@4.177.0 deploy --dry-run --config services/preview/wrangler.jsonc
```

The packaging step adds Rust, musl and crate notices under `notices/`.
The dry run checks Wrangler configuration locally. To test response headers
and MIME types, use `pnpm dlx wrangler@4.177.0 dev --local --config services/preview/wrangler.jsonc`
and choose **Replay scenario**. Expect two terminals and a single changed row.

## Before publishing

Review every file under `dist/preview`. Use a clean build directory with
no unrelated files. Review the [distribution checklist](../../THIRD_PARTY.md#distribute-a-browser-guest-build)
and provide the matching guest sources alongside the build. Large source
archives need separate download hosting. Make that location available to
recipients with the preview. Neither the dry run nor CI publishes this site
or arranges source hosting.
