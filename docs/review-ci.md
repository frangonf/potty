# Publish a runnable PR for review

Use the [Potty review action](../.github/actions/potty-preview/action.yml)
in two separate workflows. The build prepares an untrusted file. The
publisher checks that file as data, ties it to a PR head and updates a
GitHub Actions bot comment. The reviewer opens the link, inspects the
revision and chooses **Start review**. The build, publisher and web client can
run at different times on different machines.

This is a private candidate. The templates are inactive in this checkout.
Use synthetic data and follow the [threat model](specs/reviews.md). Check
[distribution obligations](../THIRD_PARTY.md#branch-preview-example)
before hosting either runtime. Never publish an application or a database
unless its contents are cleared for every member of the audience.

## Start with a standalone JavaScript repository

The [Workshop tasks project](../examples/review-ci/project) is a small,
private npm application. It needs Node 26 and npm. Its only build dependency
is a local package in `catalog/`. The frontend runs in the isolated preview
and talks to the guest Node server over `/api`. Mark a task complete to
change its disposable SQLite database.

From the trusted Potty checkout containing this guide, copy the project and
workflows into a fresh directory. This example uses the **private** publisher.
For anonymous downloads from a public repository, choose the
[static publisher](review-static.md) instead. Install only one publisher.
The [source CLI](review-cli.md#run-from-source) runs directly with Node
26.15.1. You can package the example without installing Potty dependencies.

```sh
potty="$(pwd)"
demo="$(mktemp -d)"
cp -R examples/review-ci/project/. "$demo/"
mkdir -p "$demo/.github/workflows"
cp examples/review-ci/review-*.yml "$demo/.github/workflows/"
cd "$demo"
npm ci --offline --ignore-scripts --no-audit --no-fund
npm run build
node "$potty/apps/cli/src/potty.ts" review pack review-output review.potty
node "$potty/apps/cli/src/potty.ts" review inspect review.potty --json
```

For a local test before connecting GitHub, return to the prepared Potty
checkout in your [development shell](development.md) on Linux x64 with
`cd "$potty"` and run `pnpm demo:review`. Open the printed address, select **Open review**,
then **Open file** and choose the generated `$demo/review.potty`. Compare
its SHA-256 with the CLI output, check the commands, choose **Start review**
and complete a task. On a private host, sign in before following a PR link.
Do not commit the generated `.potty` file.

In `$demo`, inspect `review-output/app.json`, `review-output/dist/` and
`review-output/server/`. The build refuses an existing output directory
to avoid republishing stale files. Commit the sources, local dependency,
lockfile and workflows to the new repository after reviewing the configuration
below. Leave generated files out. The consumer needs access to the pinned
remote action. Neither workflow requires a Potty checkout in that repository.

## Adapt an existing project

Replace the example's `npm ci` and `npm run build` in the PR job with
your locked install and build commands. Produce a fresh `review-output/`
under the repository root or adjust the action's `directory` input.

- Put your compiled frontend in `dist/` under that directory, including
  `dist/index.html`. Use same-origin paths like `fetch('/api/tasks')`.
  A browser URL using `localhost` points at the reviewer's computer.
- Put the self-contained backend and synthetic seed in `server/`. Include
  at least one regular server file. Bundle dependencies for Linux ARM64.
  Keep hidden files, symlinks, host binaries and package caches out.
- Copy an [app.json](../examples/review-ci/project/app.json) alongside
  those directories. In this example the executable is
  `/usr/local/bin/node`, the entry point is relative to `server/`, and
  the backend listens on guest `127.0.0.1` at `process.env.PORT`. The
  `/api` route includes its subpaths. Check the [manifest and file
  rules](review-artifact.md) and [schema](../specs/review.schema.json).

Try the two CLI commands above on your own output with a new filename.
They check the package structure without starting the application.
Review every file before sharing it. The packer includes all eligible
files under both trees.

## Try the complete delivery path locally

From the repository root in the [development shell](development.md), run

```sh
node --test testbench/review-ci*.test.ts
```

The [external repository test](../testbench/review-ci-external.test.ts)
installs the local dependency offline, runs the literal build and
composite shell commands in separate working directories and reads the
action outputs. The publisher starts with an empty workspace and its own
copy of the trusted action. In-memory responses simulate a fork build,
the artifact redirect, private upload and PR comment. The same test stages
and confirms a public pair and rejects a different attempt or review ID.
The Field notes test also contacts the real HTTP service on loopback.
A separate reader verifies
the link, metadata and bytes. Other tests cover static
confirmation, expired reads, a force-push during upload, replacement,
invalid sizes and digests, anonymous access and a forged comment. These
checks use synthetic GitHub responses. They do not execute the hosted
runner, upload action or a real authentication proxy.

To open the exact published Workshop tasks bytes in browser Linux, set
`POTTY_BRANCH_BASE` to the [Node guest image](../examples/branch/README.md)
directory and `CHROME` to a headless Chromium executable. From the Potty
root, run

```sh
pnpm build:sdk
export PATH="$(nix-build --no-out-link nix/review-web.nix)/bin:$PATH"
POTTY_REVIEW_CI_BROWSER=1 node --test testbench/review-ci-external.test.ts
```

The optional leg reads all three URLs directly from the generated
comment. It checks anonymous denial and then opens each URL in the
authenticated product over synthetic HTTPS. Every layout starts a new
guest, updates a task through the frontend, then releases the worker
and display. Its TLS and authentication fixtures remain local.

## Install the templates

1. Use [review-build.yml](../examples/review-ci/review-build.yml) as
   `.github/workflows/review-build.yml`. Keep that filename. Choose a
   reviewed, full Potty commit SHA for the action reference in **both**
   templates. Both select Node 26.15.1 using the pinned
   [setup-node release](https://github.com/actions/setup-node/releases/tag/v7.2.0)
   with package manager caching disabled. The publisher has no checkout,
   dependency installation or project build step.
2. Build for the selected guest architecture. Write the compiled frontend
   in `dist/`, the server and synthetic seed in `server/`, and `app.json`
   beside them. Pass the parent directory to `mode: build`. The
   [legacy fixture](../examples/branch/app.json) runs on ARM64 Node.
   The standalone packer needs no SDK install. The cap is 64 MiB including
   the inventory. No warm memory, account files or keys belong here.
3. Use a disposable GitHub-hosted runner. Keep build access read-only,
   disable checkout credentials after checkout, and withhold repository,
   cloud and publication secrets. Do not share writable caches or runners
   with the publisher. Prevent PRs from changing access to environments or
   obtaining write permissions through other workflows. A PR can change its
   build and the bytes it uploads. Treat every byte as untrusted even after
   checking the digest.
4. For private delivery, set up the [private service](#private-service) and
   install [review-publish.yml](../examples/review-ci/review-publish.yml)
   as `.github/workflows/review-publish.yml` on the protected default branch.
   Restrict its `potty-review-publisher` environment to that branch. Set the
   repository variable `POTTY_ORIGIN` to the trusted HTTPS origin without a
   trailing slash, for example `https://reviews.example.org`. Set the
   environment secret `POTTY_PUBLISH_KEY` to the service's publishing key.
   Only the trusted action step receives that secret. Never check out a PR,
   restore PR caches, install project packages or run a PR script in this job.
5. Open a test PR. In **Actions → Potty build**, open its completed build.
   Copy the decimal number immediately after `/actions/runs/` in its URL. In
   **Actions → Potty publish → Run workflow**, select the default branch.
   Enter that number in `run-id`. To require a particular attempt, enter
   its number in `expected-attempt`. Leave it blank for the latest attempt.
   For example, `/actions/runs/12345678/attempts/2` means run `12345678`
   and attempt `2`. Manual dispatch accepts one run only.
6. Only a scheduled trigger can request a poll in the supplied templates.
   For automatic private publication, set the repository variable
   `POTTY_AUTO_PUBLISH` to `true`. The example polls every 15 minutes,
   considers the newest 20 completed PR builds created in the previous
   hour and skips delivered attempts. A fork build awaiting approval is
   left alone. Approval starts a new attempt but keeps the creation time.
   Use the manual run for older or missed builds. [GitHub schedules can be delayed](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#schedule).
   Keep one publisher at a time per repository.

An operator using a separately approved `workflow_run` trigger can feed
`github.event.workflow_run.id` to `run-id` for immediate processing. This
trigger needs [extra care](https://docs.github.com/en/actions/reference/security/secure-use).
Potty's own workflow policy rejects it. The templates use dispatch and
scheduling.

### What gets trusted

The action uses [a single unarchived upload](https://github.com/actions/upload-artifact#upload-an-individual-file-unzipped)
called `review-N.potty`, retained for one day. Here N is
[GitHub’s attempt number](https://docs.github.com/en/actions/reference/workflows-and-actions/contexts#github-context).
The publisher filters by the latest completed attempt and refuses other
filenames or multiple matches. If your repository used the previous
filename, rerun the updated workflow from a fresh commit. The trusted job reads
[run metadata](https://docs.github.com/en/rest/actions/workflow-runs)
and the [artifact digest](https://docs.github.com/en/rest/actions/artifacts)
from GitHub. It follows the signed download redirect without the API
token, limits the response to the declared byte count, checks SHA-256 and
parses the inventory without extracting an archive. Only one current open
PR matching the head repository, branch and SHA can receive the link.
If the run has no attached PR array or an empty array, the publisher looks
up PRs by commit. It skips ambiguous results, including a full page of
100 candidates that might hide additional matches. After 1,000 comments
without finding its marker the action stops to avoid duplicates.

[Rerunning a workflow](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/re-run-workflows-and-jobs)
uses the original commit. Potty checks the latest run attempt, completion
status and conclusion alongside the PR head before staging, publishing,
replacing a link or retiring the previous private review. A new attempt
can supersede a build even when the head SHA stays the same. To pin one
attempt in a manual publication, pass its decimal number as
`expected-attempt`. A changed attempt returns `stale`. The original run
creation time still determines the polling window and review expiry.
After the lifetime passes, push a fresh revision to create a new build.

A successful comment offers **Open application**, **Open workspace**
and **Terminal** links to the same artifact. Each link selects a layout
and waits for the reviewer's explicit start. The comment reports the
exact build link, shortened head SHA, runtime, size, expiry and validation
scope. The PR controls the program.
A successful build cannot prove that the program is correct or starts in
the browser. GitHub has no transaction covering status checks and comment
writes. A push or rerun after the final check can leave a link to an earlier
revision or attempt. Check the SHA and linked build while reviewing.

For one run, outputs include `status` (`ready`, `staged`, `failed` or
`stale`), `id` when available, and `url` after publication. The optional
`base` input takes a second trusted review ID for comparison. Use
`lifetime-hours` from 1 to 168, measured from run creation. The default is 24. Each ID is the lowercase SHA-256 of the UTF-8 metadata JSON. The
metadata binds the binary digest, length, repository, PR number, SHA,
visibility and expiry. IDs are public identifiers, never credentials.

### Replacement and retries

Potty checks the PR head and the existing bot marker before staging or
publishing. A successful replacement first revokes the private IDs owned
by the previous marker. If a deletion fails, the marker stays intact.
Retry the same run to complete cleanup. A delayed or failed comment can
point to a revoked review until the next successful retry. The private
store expires any unannounced uploads on its normal schedule.

A comparison may name the previous private ID in `base`. Potty keeps
that ID for the comparison and tracks it for cleanup at the next
replacement. The original expiry still applies. Any other base is
managed by its publisher. Public objects follow the static provider's
lifecycle instead.

When the PR's new head has a failed build, private publication and public
confirmation replace the old link with the failure status. For private
publication, a package or startup check rejected for a newer attempt
can also withdraw the previous link. A poll can retry failed package
verification. Transfer failures retain the previous marker for a retry.
Job failures identify the affected run and a fixed phase, leaving
credentials, signed URLs and project messages out of logs.

The private publisher records a rejected startup check even on the first
delivery. Once recorded, automatic polling skips that attempt. Retry
manually or run a new attempt. Use manual publication exclusively if
checks are required. A probe job that stops before publication cannot
update the PR, and a public staging job never posts a comment.

### Match the site's runtimes

The publisher defaults to Node. Install the site with `--fastapi` before
setting the trusted publisher's `runtimes` input to `node,fastapi`. The
templates read the repository variable `POTTY_REVIEW_RUNTIMES`. The
static directory adapter accepts the same environment variable. Review
the actual installed images and keep the setting in sync when replacing
a deployment. Potty refuses a Python build on a Node-only publisher.
The service count includes every declared service. Compiled mode skips
any development-only service. Vite also requires `--vite` on the host.

## Show verified startup in the comment

By default, the comment says browser startup is untested. To require a
smoke test on a single build, run the [offline Chromium probe](review-probe.md)
in a separate, credential-free job under your control. Provide its one
line of JSON as `probe-report` and your site's installed disk digest
as `probe-image` on the **trusted** action step. Obtain that digest from
the runtime installer independently. For a static publisher, provide the
same inputs during both staging and confirmation.

```yaml
with:
  mode: publish
  run-id: ${{ inputs.run-id }}
  origin: ${{ vars.POTTY_ORIGIN }}
  probe-report: ${{ needs.isolated-probe.outputs.report }}
  probe-image: ${{ vars.POTTY_NODE_IMAGE_SHA256 }}
```

Use a required job dependency and fail if either value is empty. Supplying
neither opts out. Never use an output from the PR's build, an arbitrary
workflow input or a PR-supplied report. Keep the driver, image selection
and result channel outside the submitted application. The publisher can
check consistency but cannot authenticate how an arbitrary report was
produced. It validates the artifact digest, byte length, runtime, image,
service counts, successful checks, timing bounds and cleanup. An incomplete
or mismatched pair fails before upload. The publisher renders fixed text
and a numeric time. It never echoes application logs or report text.
Reports are disabled for the automatic multi-build poll.

The result covers the compiled initial view. It excludes development
services and cannot attest to behavior after startup. For a synthetic
end-to-end run, use `sh testbench/reviews.sh probe` on a Linux host with
a working [Chromium process sandbox](https://chromium.googlesource.com/chromium/src/+/main/docs/security/apparmor-userns-restrictions.md).

## Private service

Run `node services/reviews/server.ts` from trusted Potty sources on a
dedicated host. Use one process and store per repository and access group.
Everyone admitted by this proxy can read any known ID in this repository.
Use a secret manager to supply two different random 32-byte keys as 64
lowercase hex digits. Configure these environment variables.

| Name                | Value                                                                                      |
| ------------------- | ------------------------------------------------------------------------------------------ |
| `POTTY_STORE`       | Dedicated private directory outside the web root, on a filesystem that supports hard links |
| `POTTY_REPOSITORY`  | Exact GitHub owner and repository, for example `example/notes`                             |
| `POTTY_ORIGIN`      | Trusted HTTPS origin with no path or trailing slash                                        |
| `POTTY_READ_KEY`    | Internal key shared with the authenticating proxy only                                     |
| `POTTY_PUBLISH_KEY` | Separate key shared with the protected publisher environment                               |
| `PORT`              | Loopback port, default 8791                                                                |

The service listens on `127.0.0.1`. The [private Nginx
generator](review-nginx-private.md) wires it to an existing session
validator and, optionally, the gateway. If you use another dedicated
HTTPS reverse proxy, enforce these rules in order.

- Authenticate reviewers and authorize current repository access on the
  trusted host, including `GET /?review=<id>` and every read of
  `/reviews/<id>.json` and `/reviews/<id>.bin`. Keep public, credential-free
  runtime images and WASM available without a session cookie. The guest
  verifies these separately and omits credentials when fetching blocks.
  Preserve the query on the application entry point. Serve the reviewed
  Potty site at the root. Keep the untrusted app on a separate site
  without shared cookies. Use host-only, Secure, HttpOnly sessions.
- Only after a successful access check, forward the two review GETs
  to loopback. Strip cookies and replace the inbound Authorization
  header with `Bearer <POTTY_READ_KEY>`. Never inject the key into
  browser responses. Preserve Origin and Sec-Fetch-Site checks.
- Allow the publishing job's PUT and DELETE at `/reviews/<id>` to reach
  the service with its original bearer credential and `X-Potty-*` headers.
  Do not attach the read key to these requests. Deny other review routes.
  Keep credentials and signed artifact URLs out of logs. Disable CORS,
  shared caching and response transformation. Limit request rates, transfer
  time, disk space and upload size to fit the 64 MiB cap. The service
  accepts two concurrent transfers.
- Revoke reviewer access at the proxy. The service refuses expired reads
  and removes expired pairs once a minute. A newer preview or failed build
  follows the [replacement policy](#replacement-and-retries). The publisher
  withdraws stale uploads unless the previous or latest bot marker uses
  the same immutable pair for a review or comparison. Closing a PR alone
  leaves existing files until expiry. Previously downloaded files cannot
  be recalled.
  The [private storage guide](review-private-storage.md) describes how to retry
  a failed removal or inspect a store after an interruption.

## Static provider for public repositories

Use `mode: select` in a read-only job to select one run by ID, or set
`run-id: recent` for up to five pending public PRs from the newest 20
completed builds in the past hour. Use the `builds` output for approvals
and job matrices. Each entry contains an ID and attempt, for example
`[{"id":"12345678","attempt":"2"}]`. The older `runs` output contains
only the run IDs. Discovery checks the repository, workflow, PR head and
comment marker without fetching any build output. Leave the publication
key unset. The selector excludes closed PRs and superseded attempts.

A trusted job can select `mode: stage` with a fresh `directory`
and an explicit `run-id`. Pass the selected attempt as `expected-attempt`
when approval follows discovery. Omit the publication key. The action refuses
private and internal repositories. Use a trusted storage step to copy
only the generated `<id>.bin` and `<id>.json` into `/reviews/` on the
trusted origin. Preserve bytes, serve the binary as
`application/octet-stream` and metadata as `application/json`, apply
`X-Content-Type-Options: nosniff`, disable listing and disallow execution.
Keep all untrusted application files inside the binary.

Run `mode: confirm` for the same run, lifetime and origin after deployment.
Pass the trusted stage's `attempt` output as `expected-attempt` and its
`id` output as `staged-id`. Both inputs are required for a successful
build. Only a stage reporting `failed` leaves `staged-id` empty. In that case
skip storage and confirm the failed attempt to post the unavailable status.
Skip confirmation for a stale stage. Confirmation checks the attempt and
review ID before fetching the deployed pair. It requires
correct content types, `nosniff`, `no-store` and no `Set-Cookie` before
posting. Update both steps together when upgrading an existing deployment.

Ordinary reads now need only static hosting. Configure object lifecycle
cleanup and cache expiry independently. See the [static provider guide](review-static.md)
for a directory adapter, an Nginx route, an optional hosted S3 workflow
and the interface for your own provider. Use the directory adapter's
`static.ts expire` command for its writer lock and ownership checks.
A static URL can remain downloadable until the provider removes it.
Potty checks the expiry before accepting a review.
