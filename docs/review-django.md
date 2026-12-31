# Clay Club · Svelte, Django, SQLite and Rust

[Clay Club](../examples/review-django/) is a private example of an offline
workshop booking page. A reviewer can reserve a seat in a pottery class,
restart Django without losing the booking, then reset the whole guest.
All class names and reservations are synthetic.

The [manifest](../examples/review-django/app.json) selects `fastapi` to
use the installed ARM64 Python runtime and its SQLite library. The actual
HTTP application is Django. The fixture uses no pip installation, guest
Internet access, host mount, dedicated database server or new disk image.

## Try it in the review workspace

Run `pnpm demo:review:django` and select **Clay Club** from the example
menu. Start the review, reserve a seat and open **Split → Ports**.
Restart `workshops` to see the saved seat, then reset. Select **Files**
to inspect or edit `workshops.py`. The workspace labels the runtime
Python because this guest uses the Python image for Django.

## Build and run the standalone example

Use the [pinned development shell](development.md#toolchain) in a trusted
Linux x64 checkout. Install the root dependencies from their existing
lock. The example has a separate private pnpm workspace.

```sh
pnpm build:sdk
pnpm --dir examples/review-django install --frozen-lockfile --ignore-scripts --prod
pnpm exec tsc --project examples/review-django
mkdir -p .potty-dev
work="$(mktemp -d "$PWD/.potty-dev/workshop-XXXXXX")"
node packaging/review-django.mjs --out "$work/demo" --serve
```

Open the printed loopback address in current Chromium and choose **Start**.
The first launch initializes a fresh Linux guest and imports Django.
Reserve **Hand-thrown bowls**. The total changes from nine free seats to
eight. **Restart Django** starts a fresh Python process on the same
SQLite database. **Reset** returns the original schedule. **Stop** closes
the preview and guest. Choose **Start** again to try an independent session.
Stop the loopback server with Ctrl+C.

The [builder](../packaging/review-django.mjs) requires a new output
directory. Omit `--serve` for just the review project and portable binary.
With the same `work` variable, run

```sh
node packaging/review-django.mjs --out "$work/artifact"
sha256sum "$work/artifact/workshop.bin"
```

Inspect `project/app.json`, `project/dist/` and `project/server/` under
the selected output. The [Node SDK](review-build-sdk.md) packs those files
and validates the result. For the demo, the installer also produces a
separate owner site and isolated preview site in `site/`. Keep the whole
output private.

## Compatibility and checks

The [Svelte component](../examples/review-django/Workshop.svelte) compiles
to a browser module during the build. Its two same-origin API paths reach
independent Linux processes via the SDK.

| Route        | Guest port | Implementation                                                                                      |
| ------------ | ---------: | --------------------------------------------------------------------------------------------------- |
| `/workshops` |       4046 | [Django WSGI](../examples/review-django/workshops.py) with the ORM and a disposable SQLite database |
| `/capacity`  |       4045 | [Rust HTTP service](../examples/review-django/capacity.rs) calculating the remaining seats          |

Both bind only guest loopback. Django starts after the Rust service passes
its health check. The Python process creates the schema and fixtures on
first launch. A reservation requires a small JSON body, an explicit action
header and an available seat. The fixture has one anonymous reviewer and
no accounts or cookies. The header only distinguishes explicit requests
from regular form submissions. The app creates its Django key inside the
guest on each process start. Never use the fixture as an authenticated
booking service.

The standalone [host](../examples/review-django/lab.ts) uses the declared
`@potty/session/environment` and `@potty/session/preview` entries. The
build resolves the packed `/build` and `/assets` exports. The SDK keeps
the binary inert until the reviewer starts the guest.

Install Playwright's matching Chromium shell or set `CHROME` to a
compatible headless executable. With the SDK and nested dependencies
prepared, run the following from the repository root.

```sh
pnpm exec tsc --project examples/review-django
POTTY_REVIEW_DJANGO="$(nix-build --no-out-link nix/review-django.nix)"
export POTTY_REVIEW_DJANGO
nix-build --no-out-link --check nix/review-django.nix
POTTY_FASTAPI_BASE="$(nix-build --no-out-link nix/branch.nix --argstr backend fastapi)" \
  node testbench/review-django.ts
POTTY_FASTAPI_BASE="$(nix-build --no-out-link nix/review-python.nix)" \
  node testbench/review-django.ts
```

The example typecheck covers the TypeScript host and the JavaScript
entry and project builder. The Svelte compiler checks the component and the
build rejects compiler warnings. Both environment variables are optional
for an ordinary run. Nix resolves missing inputs on demand. The installer
checks the complete disk digest and size against the supported profiles
and verifies the Rust executable and Python ZIP against their own pins.
The two guest choices are the [ordinary runtime](review-sources.md) and
the [optimized Python image](review-python.md).

The [acceptance test](../testbench/review-django.ts) packages the example
twice and checks the matched identity and notices. A fresh synthetic
browser opens the embedded app, checks the rendered data and confirms
that Django loaded bytecode. It verifies successful reservations, rejected
invalid JSON, missing headers, nonexistent classes, a full class and an
invalid capacity query. It checks persistence over service restart,
a narrow viewport, reset, guest worker disposal and a new session. Set
`POTTY_TRACE=1` for browser messages and synthetic desktop and narrow
viewport captures under `.potty-dev/`. The negative HTTP checks generate
expected 400, 403, 404 and 409 replies.

On 2026-12-31 both disk profiles passed in Chrome for Testing
161.0.8219.4 on Linux x64. Django reported version 5.2.20 and SQLite
3.54.1. Both servers reported ARM64. The Nix repeat check passed, and
the builds produced the same 7,192,137-byte artifact with SHA-256
`655c29485dd3fdf7c0caf12741e5e956ee469dad9e68ab810ad767e52c31c80e`.
The Python ZIP accounted for 5,140,793 bytes, the Rust executable for
431,672 bytes and the combined notices for 1,557,955 bytes.

This exercises a compiled Svelte client and the Python standard library's
single-process WSGI server. SvelteKit, hot reload, Django admin, ASGI,
authentication, arbitrary native Python extensions, full HTTP support
in the Rust fixture and physical mobile devices remain unverified.

## Sources and notices

The application carries `dist/licenses.txt`. Review it with the base
image's [source kits](review-sources.md), SDK notices and the project's
[distribution guidance](../THIRD_PARTY.md) before considering redistribution.

- [The nested pnpm lock](../examples/review-django/pnpm-lock.yaml) pins
  Svelte 5.55.0, esm-env 1.2.2 and clsx 2.1.1. The
  [project builder](../examples/review-django/project.mjs) checks the
  browser bundle input graph and includes each MIT license from the
  nested install. The repository's esbuild is a build tool.
- [The Nix recipe](../nix/review-django.nix) uses the pinned
  `python3Packages.django.src`, `asgiref.src` and `sqlparse.src` inputs.
  Django 5.2.20, asgiref 3.13.0 and sqlparse 0.6.1 use BSD-3-Clause.
  Django also ships `LICENSE.python` for incorporated Python code.
  [The archive builder](../examples/review-django/bundle.py) keeps the
  pure Python sources and adds CPython 3.14.11 bytecode with checked
  source hashes. It fixes ZIP timestamps and paths. It runs no upstream
  package installers. The guest imports the ZIP directly. There is no
  archive extraction into a host or application directory.
- [The Rust toolchain](../nix/rust.nix) supplies Rust 1.100.1 and
  `aarch64-unknown-linux-musl`. No additional crates are installed.
  The recipe includes the standard library's copyright inventory and
  MIT, Apache-2.0, LLVM exception, Unicode-3.0 and BSD-2-Clause texts.
  It verifies the target libc archive before including the
  [musl 1.2.5 notice](../packaging/musl-1.2.5-COPYRIGHT).

The Python ZIP and Rust executable are application dependencies. Neither
contains guest memory. Keep the Nix input versions and reviewed hashes
in step when upgrading. A license inventory and local acceptance run
do not authorize publication.
