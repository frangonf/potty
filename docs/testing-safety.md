# Test isolation and real-setup protection

## Current scope

The user has approved a small repo-local testbench. Neovim is explicitly out of
scope. Protect the real vault, Obsidian app/profile state, CLI registration, and
personal editor configuration. Do not inspect private notes or configuration to
create fixtures.

The [core testbench](testbench.md) now creates synthetic vaults and runs native
PTY/Ghostty tests with test-owned environment directories. It does not launch an
application, register a vault, install a plugin, or call Obsidian CLI. No VM or
isolated Obsidian application harness has been provisioned or verified.

The separate [diagnostic preparation command](history/obsidian-local-dev.md) now creates
a fresh fixture with a disabled development plugin and a copied portable bundle.
It still does not launch Obsidian or establish VM isolation. The user has since approved running this guarded diagnostic in the normal local
Obsidian app, using only the generated synthetic vault, without a VM. Verify its
canonical path and fixture identity before enabling or invoking the plugin.
The user also approved the first interactive pane, its keyboard/resize checks, and
closing its owned shell. Plugin reloads must stay scoped to this exact test vault.
This is protection against accidental targeting, not filesystem confinement.

On 2026-11-12, the user also approved the normal `potty` plugin in that exact synthetic
vault. Its user mode loads the real account shell and startup files when the user
opens it; private state is outside the vault under `$XDG_STATE_HOME/potty` or
`~/.local/state/potty`. Agents must not inspect or copy those startup files.
Automated tests continue to use synthetic configuration only. Packaging does not
imply permission to open the app or register another vault. Ordinary pane closure
and reopening are approved in that exact vault. App-wide restart, crash, and
persistent-session lifecycle tests remain subject to the isolated-environment rules below.

## Three separate levels

### 1. Core development: available now

Use `pnpm bench` for real headless tests and retained reports. Use
`pnpm bench:prepare` to create a synthetic development vault without opening it.
Both commands have a fixed repository-local output location, reject common path
mistakes, and retain previous runs. See the testbench documentation for limitations.

This protects against accidental target selection and inherited user configuration.
It is not OS-level confinement: processes still have the current user's filesystem
permissions. Run inside an approved isolated guest if that boundary is required.

### 2. Native UI development: a distinct opt-in action

Obsidian officially recommends a separate development vault, not development in
the main vault. The generated vault is suitable for that workflow once there is
a runnable plugin. Opening it in the normal installed app is **not** a zero-contact
action: registration, global caches, and active-vault selection can change.

Do not automatically open it, install plugins into the real vault, change the
host CLI registration, or use real notes/configuration. Discuss and obtain explicit
agreement before running the native UI loop. Prefer plugin-scoped reloads over
app-wide restart. A development vault does not confine a shell to that folder.

### 3. Host lifecycle and destructive failure tests: isolated environment

Use an approved disposable macOS VM or separate test machine for app-wide
quit/restart, crashes, detached-session cleanup, and CLI-routing failure tests.
A temporary vault, copied app bundle, changed HOME, or unverified
`--user-data-dir` argument is not proof of application/CLI isolation.

Before those tests:

- Use a fresh guest account, official test installation, and synthetic vaults.
- Do not mount/copy personal data or share host directories, clipboard, USB devices,
  editor/agent sockets, or host URL/application-control bridges.
- Do not sign into real sync accounts. Keep the guest offline for local tests;
  host-only networking still permits contact with the host and is not sufficient.
- Prepare a stopped-guest checkpoint. Reset between independent scenarios, not
  during the particular app quit/restart scenario being measured.
- Keep runtime, socket, caches, logs, and cleanup guest-local. Track owned processes;
  never use broad name-based `killall` or `pkill` cleanup.
- If CLI testing is needed, use the guest-local CLI and explicit fixture vault ID.
  Verify its path/marker before modifications. Unknown targets must fail rather
  than fall back to the active vault. No host CLI discovery or registration.

Provisioning requires agreement on the tool and resource budget; the core testbench
command does not install a hypervisor or create OS accounts.

## Findings retained from the review

- The earlier main-executable probe returned `Opened .../probes/native.mjs`.
  It interacted with Obsidian. No vault-content change was established, but it was
  not a zero-contact test. Do not repeat it against the real application.
- `packages/sidecar/probes/run.mjs` is a generic runtime probe, not an isolation
  layer. The core testbench does not accept an Obsidian executable argument.
- The portable-runtime experiment's `allow default` sandbox denies network and
  Nix reads only. It does not protect other home-directory or vault paths.
- Obsidian CLI can choose the current-directory or active vault, and can launch
  the app. Explicit targeting reduces routing mistakes; it is not a security boundary.

## Host-test evidence and remaining coverage

The native diagnostic has passed in real Obsidian; see [recorded evidence](history/obsidian-local-dev.md).
The installed first prototype uses private pipes and ends its session on pane closure.
The [session manager](history/session-prototype.md) has headless tests and was deployed to
both approved test-vault plugins on November 12. Earlier installed-version descriptions
above refer to the November 6 pipe-based prototype.
The manager keeps sessions across pane closure, but stops them on plugin unload.
Do not automatically update those plugins or open the app during artifact preparation.
Ordinary pane close/reopen checks are approved in the exact synthetic vault.
App-wide restart, crash, and persistent-session lifecycle tests require the separate
approval and isolation described above. For future lifecycle tests, record OS, architecture, installer/Electron and app versions,
Node/native versions, fixture identity, and procedure. Verify launch from the renderer, private local
transport, and known snapshots. Then verify the same live PTY/program across pane
closure, disconnect/reconnect, and guest Obsidian quit/restart. Test incompatible
versions, stale sockets, explicit shutdown, and cleanup.

Do not scan or hash the real vault as a way of proving it was untouched. Backups
are not isolation. VM correctness evidence does not establish native hardware
latency or compatibility with every personal plugin. No Neovim coverage is planned
for this testbench.

## Sources

- [Build a plugin](https://docs.obsidian.md/Plugins/Getting+started/Build+a+plugin): use a separate development vault.
- [Development workflow](https://docs.obsidian.md/Plugins/Getting+started/Development+workflow): plugin reloads.
- [Plugin security](https://help.obsidian.md/plugin-security): plugins inherit the app's permissions.
- [Obsidian CLI](https://help.obsidian.md/cli): startup and vault targeting.
- [How Obsidian stores data](https://help.obsidian.md/data-storage): vault-local and global state.
