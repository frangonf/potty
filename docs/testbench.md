# Core testbench

The testbench runs real native PTY/Ghostty tests with fresh synthetic state.
It uses Node's built-in test runner and the existing dependencies. It does not
launch Obsidian, invoke its CLI, load Neovim, download runtimes, or install plugins.

## Run

```sh
devenv shell
pnpm install --frozen-lockfile
pnpm bench
```

Or use the Nix task:

```sh
devenv tasks run potty:bench
```

A passing run exits 0. A failed assertion, launch failure, output limit, or deadline
exits nonzero. The default suite deadline is 60 seconds. Output is limited to 4 MiB.
Each run creates a new directory under the repository's ignored `.potty-dev/`:

```text
.potty-dev/
  .potty-testbench              # ownership marker
  run-<unique>/
    vault/
      .potty-fixture.json       # schema and run identity
      .obsidian/community-plugins.json  # empty enabled-plugin list
      Welcome.md               # synthetic data only
    home/
    tmp/
    config/
    cache/
    state/
    data/
    reports/
      result.json              # outcome, runtime versions, test paths, timing
      junit.xml                # Node's test report, possibly incomplete on a timeout
      output.txt               # test stdout and stderr
```

The printed JSON identifies the exact run and vault. `result.json` is the run's
outcome; a partial JUnit file after a killed process is not a successful result.
Reports contain local paths, not a dump of the parent's environment.

There is no reset or automatic pruning command. A second run does not overwrite
or delete the first run's evidence. Remove only finished run directories you have
reviewed; do not repoint `.potty-dev` at another location.

## Prepare a development vault

```sh
pnpm bench:prepare
```

This creates the same fixture directories without running tests. It **does not
open or register the vault**, and does not install an empty application entry point
as a plugin. There is still no product terminal adapter. A separate opt-in
[diagnostic preparation command](obsidian-local-dev.md) creates an additional fixture
with a disabled development plugin for isolated guest testing.

The vault can be used later for explicitly approved UI development. Do not copy a
personal `.obsidian` directory into it. Opening it in the normal Obsidian app is a
separate action with the risks described in [test isolation](testing-safety.md).
CLI commands intentionally accept no destination or executable arguments. Their
workspace is resolved from the script's location, not the caller's current directory.

## What is tested

The headless suite runs `packages/sidecar/probes/*.test.mjs` using the current Node
executable, not an executable resolved from PATH:

- Loading both native dependencies and getting a full styled snapshot from a PTY.
- UTF-8 split across individual bytes, wide-character cell width, and styling.
- Engine resize, cursor addressing, and primary/alternate display restoration.
- Real shell input and resize: the child reads a unique input token, prints a
  distinguishable reply, and reports its PTY dimensions through `stty size`.
  Input echo alone cannot satisfy the assertion. The shell must exit and be reaped.
- Missing dependencies, wrong/missing runtimes, non-JSON responses, nonzero exits,
  deadlines, and probe CLI status.

The harness itself is tested separately with `pnpm test` (also in `potty:check`):

- Fresh private directories, synthetic fixture identity, and no enabled plugins.
- Rejection of symlinked or unmarked output directories and detected parent vaults.
- No reset or reuse of an earlier run's vault.
- Actual child-process environment isolation, failure reporting, and JUnit output.
- Empty test-file selection, deadline failure, run-owned process-group cleanup,
  fixed CLI scope, and CLI failure exit status.

These are native-dependency acceptance checks, not a complete terminal product
suite. No skipped tests are used to represent missing Obsidian functionality.

## Safety and limits

- New run directories have mode `0700`. The runner supplies a small environment:
  test-owned HOME/TMP/XDG paths, fixed PATH, locale, and TERM. It does not forward
  Node options, credentials, SSH-agent addresses, editor sockets, or shell startup
  variables from the parent environment.
- The generator checks ancestor `.obsidian` names without reading their contents.
  This catches normal nested-vault mistakes, not custom configuration-folder names
  or arbitrary sync setups. Keep the repository outside real vaults and synced
  personal folders. This is still your responsibility.
- Existing `.potty-dev` must be a real directory with the expected regular-file
  ownership marker. These checks prevent common path mistakes; they are not a
  defense against a malicious process racing filesystem operations as the same user.
- The runner uses a separate Unix process group and stops only that group on
  completion or timeout. PTY tests also own their shell cleanup and timers.
  Deliberately detached services can escape a process group; this harness is not
  a general-purpose service supervisor. Session persistence tests need explicit
  lifecycle ownership and belong in the isolated host-test environment.
- The fixed native smoke shell prints only a constant sample from `/tmp`. The
  input/resize shell uses a fresh test-owned temporary directory. Neither sources
  the user's interactive shell configuration.
- A clean environment and a separate vault are **not a filesystem or network
  sandbox**. The test processes retain the current OS user's permissions. Use the
  approved isolated environment when OS-enforced separation is required.
- The harness and probes are `.mjs` and have behavioral tests, but are not included
  in the workspace TypeScript check. The native suite is Unix-only and has been
  exercised on macOS arm64. No Windows support is claimed.

## Deliberately not added

No Neovim integration, browser automation framework, VM installer, benchmark
thresholds, hot-reload plugin, or real-app CLI wrapper. Those would not improve
coverage of the current empty Obsidian entry point.

The next integration layer needs an actual host adapter and session manager:
launch the packaged runtime from Obsidian, attach/detach through a private local
transport, and verify live state across guest Obsidian quit/restart. Until those
exist and pass, this testbench must not be described as testing terminal UI,
mode-aware keyboard input, paste, terminal replies, session persistence, or
Obsidian compatibility.

## Engine compatibility

The [shared cases](../packages/sidecar/probes/engine-contract.mjs) exercise
split UTF-8 bytes, cell width and styling, alternate screens, resize, OSC 8
link text, hidden cursors and SGR mouse reporting. The mouse case checks the
binding directly. The plugin does not yet send mouse events.

The pinned native binding lacks the key, paste and reply hooks required by
the input cases. Its API inventory makes an upgrade trigger a review. Register
the input cases only for adapters with those hooks. They require application
cursor mode transitions, refusal of unsafe paste, bracketed Unicode paste and
single, ordered replies to split cursor queries without rendering a frame.

### Sidecar WASM experiment

The ordinary suite uses the development-only wrapper 1.8.1 and its bundled
1.0.2 small module. The separate [official 1.1.0 small module](https://release.files.ghostty.org/libghostty-vt/1.1.0/ghostty-vt-1.1.0-small.wasm)
is a local input to the comparison. Verify its signature with the
[official release key](https://lib.ghostty.org/vt/installing.html) before use.
The probe checks the release SHA-256 and embedded version. It downloads nothing.

From the repository root in the pinned shell, run the following with the
absolute path to the verified file.

```sh
POTTY_VT_WASM=/absolute/path/ghostty-vt-1.1.0-small.wasm \
  node --test packages/sidecar/probes/{manager,wasm}.test.mjs
```

The manager starts a clean Bash PTY with the experimental worker, resizes it,
detaches, then lets the shell ask for its cursor position. Reattachment must
recover the same PID and the shell's confirmation. The adapter buffers up to
64 KiB of reply bytes per drain. It writes them after the parser returns and
fails explicitly on overflow. Engine-level tests cover a single arrow,
left-button SGR events, bracketed paste, Unicode and cell attributes. These
are limited probes. No new input operations are available on the plugin wire.

The published package exposes cell reads through the browser entry. This probe
instantiates the verified module directly in Node without a DOM. It uses two
internal wrapper files for effects and paste. Those paths can change. Keep the
adapter out of the shipped plugin until there is a supported interface, a wider
input suite and measured performance. The normal plugin uses the native worker.

[Headless performance measurements](performance.md) describe the separate
`pnpm bench:perf` workload. The normal correctness suite has no latency thresholds.
