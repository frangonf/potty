# Serve a public PR preview from static storage

Use this option when **anyone may download the entire application, backend
and seed data**. The reviewer opens `https://reviews.example.org/?review=<id>`.
The trusted Potty site and two ordinary files are enough for a review. The
publisher can exit after updating the PR comment. No GitHub token or
reviewer login is needed to read the files.

Choose an [operator-owned directory](#prepare-a-site) or the
[GitHub-hosted S3 publisher](#publish-to-s3-from-actions). Both need a
trusted root site and a separate display site.

Only public repositories qualify. The identifier authenticates bytes and
provides no access control. A force-push, closing a PR or making the repository
private will leave existing downloads public. Even a failed confirmation can
leave a public copy. For private or authenticated previews use the
[private service](review-ci.md#private-service) on a separate origin and store.

## Prepare a site

1. Follow the [build instructions](review-ci.md#install-the-templates) for
   `.github/workflows/review-build.yml`. Keep the build on a disposable runner
   with read-only access. Review the [threat model](specs/reviews.md) and
   [runtime distribution obligations](../THIRD_PARTY.md#branch-preview-example).
   Install only one publisher for the repository.
2. Serve the reviewed Potty site at the root of a dedicated HTTPS origin.
   Keep the preview app on its separate untrusted site. The Potty origin
   must be free of cookies, authentication middleware and redirects.
   Do not share domain cookies with other sites.
3. On a trusted POSIX host, provision Node 26.15.1 and a reviewed, read-only
   Potty checkout at `/opt/potty`. Give the publisher its own unprivileged
   account and a dedicated directory on a filesystem supporting hard links.
   Protect all parent directories from other writers. The web server should
   have a separate account and read-only access.
4. As the publisher, create and initialize the empty directory once.
   Substitute your exact GitHub repository name for `example/workshop`.

```sh
install -d -m 755 /srv/potty/reviews
node /opt/potty/services/reviews/static.ts init /srv/potty/reviews example/workshop
```

The hidden marker binds this directory to one public repository. Do not mix
in private files or expose the whole directory. The [Nginx include](../examples/review-ci/static/reviews.nginx.conf)
allows anonymous GET and HEAD requests for `/reviews/<id>.json`,
`/reviews/<id>.bin` and optional `/reviews/<id>.layers`. Include it before other regular-expression routes in
the HTTPS server. Exclude this prefix from application fallbacks, script
handlers, caching and transformations. Preserve the site's required isolation
headers. Validate the final configuration on your host.

The metadata requires `application/json` and the binary requires
`application/octet-stream`. Send `X-Content-Type-Options: nosniff` and
`Cache-Control: no-store`. Reject Cookie and Authorization headers. Never
extract files into the web root, execute application code or set a cookie
on a review response.

To let the browser reuse [unchanged application files](review-layer.md)
across public PRs, build this host with `--layers` and set
`POTTY_PUBLIC_LAYERS=1` on the trusted directory publisher. The extra index
is generated after inspecting the uploaded pair. It expires with the pair.
Public files may remain on a reviewer's device. The S3 example publishes
the ordinary pair only.

## Publish one build

Select a completed PR **build run ID** before the one-day GitHub upload
expires. Use a protected operator job to supply `POTTY_GITHUB_TOKEN` to
the following command only. For a site installed with `--fastapi`, set
`POTTY_REVIEW_RUNTIMES=node,fastapi` in the operator job. The default
publisher accepts Node builds only. The token needs Actions and contents read access
and permission to write PR comments for the selected repository. Leave
`POTTY_READ_KEY` and `POTTY_PUBLISH_KEY` unset. Keep credentials, signed
download URLs and untrusted build code out of the publisher's logs and
working directory.

```sh
node /opt/potty/services/reviews/static.ts publish \
  /srv/potty/reviews example/workshop https://reviews.example.org 12345678 24
```

The last argument sets the lifetime in whole hours from build creation,
between 1 and 168. The command stages in a fresh private directory, installs
the public pair and rechecks the exact run attempt and its PR head. A rerun
returns `stale` even if it produced identical bytes. Confirmation verifies
the anonymous GET status, MIME types, nosniff header, absence of Set-Cookie,
lengths and digests before posting a link. The JSON result reports `ready`
with the URL, `stale` for a superseded build or `failed` for an unsuccessful
build. A verification or installation error exits unsuccessfully. Inspect
the site and rerun the same command after resolving any failure.

Use the protected workflow below for repeatable bot comment updates.
The publisher recognizes only comments by `github-actions[bot]`. An operator
token belonging to another account can post additional comments on retries.

## Publish to S3 from Actions

Use the [inactive publisher template](../examples/review-ci/static/review-publish.yml)
with the unprivileged [build workflow](../examples/review-ci/review-build.yml).
This alternative needs a bucket and a trusted HTTPS site serving its
`reviews/` prefix. It does not need the directory installer. Keep storage
private to your CDN or web server. Configure the public path to allow only
the two digest-named objects, require HTTPS and set the same response
headers as the directory variant. Do not serve lists or cookies. Set a
retention rule for this prefix, including old versions if versioning is
enabled, and enforce a storage budget. Cleanup is independent of the
application's expiry checks.

1. Copy the publisher as `.github/workflows/review-publish.yml`. Keep the
   workflow on the protected default branch. Configure the
   `potty-static-publisher` environment to allow only that branch and
   require operator approval. Review the trusted action pins, including
   the [AWS credential action](https://github.com/aws-actions/configure-aws-credentials/releases/tag/v6.3.3).
2. Follow [GitHub's AWS OIDC setup](https://docs.github.com/en/actions/how-tos/secure-your-work/security-harden-deployments/oidc-in-aws).
   Restrict the role's trust to the exact repository and protected
   environment subject and the `sts.amazonaws.com` audience. Verify the
   actual subject format for your repository. Grant only `s3:PutObject`
   on the intended bucket's `reviews/*` keys. Require
   [conditional writes](https://docs.aws.amazon.com/AmazonS3/latest/userguide/conditional-writes.html)
   with `If-None-Match: *` in the bucket policy. Give the role no read,
   delete, list or site update permissions.
3. Set repository variables `POTTY_UPLOAD_ROLE` (the role ARN),
   `POTTY_AWS_REGION`, `POTTY_REVIEW_BUCKET` and `POTTY_ORIGIN` (the
   trusted HTTPS origin without a trailing slash). Set
   `POTTY_PUBLIC_STATIC=true` only after checking the role, branch and
   environment restrictions.
4. In **Actions → Potty build**, open the completed PR build. Copy
   the decimal number after `/actions/runs/` in the URL. Dispatch
   **Potty public static review** on the default branch with that single
   `run-id`. For example, use `12345678` for `/actions/runs/12345678/attempts/2`.
   The selector discovers the latest attempt for approval.
   Review the run ID and attempt shown in the deployment job name before
   approving it. The action checks repository visibility and the selected
   attempt before staging the files. The upload step receives temporary AWS credentials
   for 15 minutes. It uses
   [AWS CLI conditional uploads](https://docs.aws.amazon.com/cli/latest/reference/s3api/put-object.html)
   with SHA-256 checksums, sending the binary first. On an unsuccessful
   write, an identical anonymous download can satisfy that step.
   A mismatch fails without overwriting existing bytes.
5. The final action verifies the staged attempt and review ID and checks
   anonymous reads of the two objects. The bytes must match the build
   and the responses must have the expected MIME
   types, `nosniff`, `no-store` and no `Set-Cookie`. It then updates the
   bot comment. Deleting a PR does not remove a copy from S3.

### Select pending builds on a schedule

Keep manual dispatch available for recovery. The supplied template
reserves `recent` for scheduled events. To check for updates every
15 minutes, set the repository variable `POTTY_AUTO_PUBLISH=true`.
[Scheduled events](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#schedule)
can be delayed. The `select` job uses read-only permissions. It checks up
to 20 completed review builds created during the last hour, including
the latest attempt and PR head. It passes at most five run ID and attempt pairs,
one per PR, to the [publication matrix](https://docs.github.com/en/actions/how-tos/write-workflows/choose-what-workflows-do/run-job-variations#using-an-output-to-define-two-matrices).
There is no deployment job when the list is empty. The deployment jobs
run one at a time and retain the configured environment approval. Each
job independently rechecks the selected attempt, PR and artifact. An
attempt that changes while waiting for approval needs a fresh selection.
One rejected build does not cancel the rest of the matrix.
Use an explicit run ID for a
missed build before the upload expires.

The template needs the same pinned Potty action for selection, staging,
confirmation and the PR build. Set `POTTY_REVIEW_RUNTIMES=node,fastapi`
only for a site provisioned with the Python image.

## Deploy a staged pair to the directory

The storage step can also run independently between `stage` and `confirm`.
Use the protected staging directory and the **ID returned by the trusted
stage**. A digest supplied by a PR cannot authorize publication.

```sh
node /opt/potty/services/reviews/static.ts deploy \
  /srv/potty/reviews example/workshop "$STAGE" "$REVIEW_ID"
```

In the [confirmation step](review-ci.md#static-provider-for-public-repositories)
pass `steps.stage.outputs.attempt` to `expected-attempt` and
`steps.stage.outputs.id` to `staged-id`. Keep the same run ID, lifetime,
runtime selection and origin. A changed attempt or a different review ID
returns `stale` without posting a link. Storage lifecycle rules still apply
to objects uploaded before the change.

## Expire old reviews on disk

Schedule this command under the publisher account, for example once a
minute, without any GitHub credentials.

```sh
node /opt/potty/services/reviews/static.ts expire /srv/potty/reviews example/workshop
```

Each pass verifies up to 128 MiB of expired binaries and removes up to
32 pairs. Inspect the JSON `removed` count. Repeat when `more` is true.
Investigate `skipped` counts, which can indicate malformed objects, links,
foreign metadata or missing data. Cleanup preserves unrelated files. Use
this adapter's expiry command so cleanup and publication use the same lock.
Monitor disk usage and enforce a volume quota. The directory limit is 8,192
entries including the marker and writer lock, at most 4,095 complete pairs.

The client checks expiry. A static server may still serve bytes until
cleanup runs. Previously downloaded files cannot be recalled. The writer
uses exclusive links and exposes each complete file read-only, binary first
and metadata last. Repeating an install requires identical content. An
interruption may leave an orphaned binary, temporary file or writer lock.
Stop writers, verify ownership and inspect incomplete operations before
clearing a stale lock and retrying the same ID. Never sweep unknown files
automatically.

## Use another storage provider

The [trusted Node adapter](../services/reviews/static.ts) exports
`publishStagedReview`, `publishStaticBuild` and the `StaticProvider` interface.
The provider receives only a validated `PublicReview` with `id`, `bytes`,
`json` and parsed `metadata`. For example, the directory adapter plugs into
the staging step directly.

```ts
import {
  publishStagedReview,
  staticDirectory,
  type StaticProvider,
} from './services/reviews/static.ts'

const repository = 'example/workshop'
const provider: StaticProvider = staticDirectory(
  '/srv/potty/reviews',
  repository,
)
await publishStagedReview(
  { directory: stage, id: reviewId, repository },
  provider,
)
```

For another backend, implement `publish(review)` with a fixed, trusted
destination and independent expiry handling. Store the original bytes at
`<id>.bin` and commit `<id>.json` last. Create objects only if absent, verify
identical content on retry, and retire both at `metadata.expiresAt`. Keep the
64 MiB limit, default-deny path handling and anonymous response checks. The
provider receives no GitHub credentials. Deploy storage credentials only to
the trusted publisher.

Run `node --test testbench/review-static-provider.test.ts` from the Potty
checkout for synthetic GitHub responses, a disposable filesystem and a
loopback HTTP site. The suite runs the exact upload script with local doubles for AWS CLI and curl. It also inspects the server template.
The separate [Nginx deployment check](review-nginx.md) covers the directory
provider, TLS and a real isolated browser session. Neither suite publishes
anything to GitHub or AWS.
