# Embed a Potty workspace

A session belongs to its execution host. React owns a view. Each live session
has one PTY, a Ghostty engine, a session ID and up to one controller.
Watching, attaching, renaming, resizing and closing travel as separate
messages. Potty does not insert a command prefix, screen multiplexer or
status bar into a running terminal. Render tabs, panels and splits in the
application. Let only the controller set PTY dimensions.

## Try it locally

In the [development shell](development.md), run the following.

```sh
pnpm build:workspace
pnpm demo
```

Open [the workspace](http://127.0.0.1:5173) in a browser with WebAssembly
JSPI. **New shell** creates a PTY. **Run** starts a program with a literal
argument array, for example `["/bin/sh","-i"]`. Switch sessions in the
sidebar. Run `echo $$`, detach, then select the same session and compare
PIDs. The default is four sessions. Use the selector beside **Sessions**
to change the browser guest limit from 1 to 8. A lower limit keeps existing
sessions available. For a connected project the count follows the
[host setting](platform.md#change-a-projects-session-limit).
The most recent 32 task results
stay in memory. An exit code describes the process, never an inferred
completion based on a title, bell or prompt.

The default offline workspace starts in `/work`. Use **Bundles…** to
[review inputs and reproduce a check](specs/reproduction.md#try-the-prototype)
in a fresh guest. This feature stays off in networked and custom images.

| Execution host | Where the shell runs                                       | What survives a closed panel                                                                |
| -------------- | ---------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Browser        | Linux ARM64 via Unkernel and Ghostty in a dedicated worker | Sessions and files while the page owns the guest. Reload ends it. No network by default.    |
| Local project  | Node sidecar on the host                                   | Shells while that manager lives. The app can reattach after a reload with its private link. |
| Obsidian       | Standard plugin's vault manager                            | The same PTY through the plugin, browser gateway or CLI. Closing a pane detaches.           |
| Remote machine | Host manager with a loopback gateway reached through SSH   | Sessions while the remote manager lives, independently of the forwarding connection.        |

Changing the backend selects a different session list. A browser-owned
guest cannot migrate its running processes into an Obsidian sidecar.
To move between devices, start the work on a shared execution host.

The [static NetBird build](netbird.md) can join a private network from a browser
guest. It uses the same workspace and session API. A peer can reach remote
services during the tab's lifetime. The remote service owns any persistent work.

## Build and install the SDK packages

Build matching session and React archives from the same checkout.
Each package sets `"private": true` to prevent accidental publication to npm.
You can still install the archives in another app. Use an absolute output
directory. Set `POTTY_VT_WASM` to the [verified 1.1.0 file](testbench.md#sidecar-wasm-experiment)
to match the evaluation build. The pinned wrapper bundles the same file, so this is optional.

```sh
pnpm build:sdk
mkdir -p dist/packages
pnpm --filter @potty/session pack --pack-destination "$PWD/dist/packages"
pnpm --filter @potty/react pack --pack-destination "$PWD/dist/packages"
```

In a React app with a bundler and a static public directory, install both
archives together. The asset copy is needed only for a browser guest.

```sh
pnpm add /path/to/potty-session-1.0.0-rc.1.tgz /path/to/potty-react-1.0.0-rc.1.tgz
mkdir -p public
node --input-type=module -e "import { copyGuestAssets } from '@potty/session/assets'; await copyGuestAssets('public/potty')"
```

Choose a fresh destination for each build. The Node installer refuses
to overwrite a directory. Host-only builds can skip it. See the
[external SDK guide](external-sdk.md) for a persistent command shell,
a custom renderer and a panel sharing one controller.

```tsx
import { PottyPanel } from '@potty/react'
import type { Workspace } from '@potty/session'
import { createGuest } from '@potty/session/guest'

// Call once from a user action. Keep this object above panel navigation.
export async function openGuest() {
  const workspace = await createGuest({ assets: '/potty/' })
  const sessionId = await workspace.start({ name: 'Development' })
  return { workspace, sessionId }
}

export function Terminal(props: { workspace: Workspace; sessionId: string }) {
  return <PottyPanel {...props} style={{ height: 480 }} />
}
```

Use `observe` for a viewer. The [example application](../apps/workspace/src/workspace.tsx)
uses `useSessions(workspace)` for the switcher. Handle application focus and
mode shortcuts outside the terminal. Give the panel a defined height and
release the workspace with `await workspace.dispose()` only at the end of
its lifetime. The application can render on a server. Start guests on the
client. Serve worker scripts as JavaScript and WASM as application/wasm.

## Handoff across clients

With a running standard plugin and a disposable test vault, the following
command joins the plugin manager. To use a standalone project instead,
omit `--obsidian` and point to a project directory.

```sh
potty web --obsidian --project /absolute/test-vault --port 49152 --app-origin http://127.0.0.1:5173
```

Keep the gateway on loopback. From another device, use your existing SSH
access to forward the gateway port. Add the second forward only if the
React demo is also running on the execution host.

```sh
ssh -N -o ExitOnForwardFailure=yes -L 127.0.0.1:49152:127.0.0.1:49152 -L 127.0.0.1:5173:127.0.0.1:5173 user@host
```

In the React demo, choose **Change backend** on localhost or HTTPS. Enter
the private link printed by the gateway. A trusted app can instead call
`hostWorkspace(link)` from `@potty/session`. Anyone with this link and
access to the endpoint can operate shells. Keep the link out of storage,
logs, screenshots and untrusted pages. The origin must match exactly.
Use the same loopback ports on both machines. Closing the tunnel alone
does not revoke the link. Stop the gateway to revoke it.

Use **Switch terminal session** in Obsidian to watch an attached shell.
Detach in the browser. Select the session again in Obsidian to take
control. To reverse direction, close the pane and click **Take control**
in the watching React app. Keep the manager running throughout.
See [testing safety](testing-safety.md) for native and lifecycle tests.

## Browser coding tools

The base guest contains a small shell. A trusted deployment can supply
a Linux ARM64 executable up to 320 MiB per tool and a compatible root
filesystem. See [Unkernel's SDK](https://github.com/pithings/unkernel) for
matching images. The private demo takes a verified Alpine image and the
ARM64 Linux musl Codex executable. It serves only explicit assets over
loopback and computes the digest before serving. Verify the sources of
both inputs separately. The worker checks the executable digest before
setting execute permission inside the guest.

```sh
pnpm demo /trusted/alpine.erofs /trusted/codex
```

Choose **Run → Codex**. This command boots offline.

### Use the host connection for Codex

Build the new workspace first. In a private terminal on the host, pipe an
OpenAI API key from your credential manager to the following command.
Replace MODEL with a Responses-compatible model available to your API project.
The server reads a single key from standard input until EOF and needs a
private terminal on standard error. Keep secrets out of arguments and logs.

```sh
pnpm build:workspace
# Connect the credential manager's output to stdin for this invocation.
pnpm demo:codex /trusted/alpine.erofs /trusted/codex MODEL
```

If your guest lacks Bubblewrap, append two trusted, signed Alpine package
paths after MODEL, libcap2 first and bubblewrap second. This installs the
sandbox dependencies inside the transient guest on first launch using
`apk add --no-network`. A CLI that starts successfully can still fail when
it tries to run a command without its sandbox. Alpine 3.24.4 ARM64 was
tested with libcap2 2.78-r0 and bubblewrap 0.12.0-r0.

Open [the paired demo](http://127.0.0.1:5174) locally or forward port 5174
over SSH. Paste the temporary **pairing token** printed on the host into
the browser. Never paste your API key. Choose **Run → Codex**. This
uses API billing. Every process in that guest can make requests. Use
only trusted files, tools and pages. The token grants 32 requests or
30 minutes, whichever comes first. Stop the server to revoke it immediately.
This private demo trusts its local operator and uses one token per server.
The React app checks token format at startup. The server verifies each POST.

The guest reaches only `http://127.0.0.1:8123/v1/responses` through a
BusyBox and kwbox relay. The browser sends the body over the same origin
to the host. The server specifies the upstream, model and output cap
(4096 tokens). It accepts text and local tools. Hosted tools, general
internet access, package downloads, login flows, image inputs and ChatGPT
subscription credentials are outside this mode. Untrusted tools can still
send accessible text to the provider and spend your API budget. Set
appropriate provider limits. Keep separate trust domains in separate guests.

### Browse public developer sites from Alpine

This separate preview gives guest programs outbound TLS on port 443 to
the [listed public sites](../packaging/internet.mjs). No Wisp, provider key,
host shell or project directory is needed. Use a trusted Unkernel Alpine
image with an up-to-date CA bundle.

```sh
pnpm build:workspace
pnpm demo:internet /trusted/alpine.erofs
```

Open [the internet preview](http://127.0.0.1:5180/) in a recent Chromium
browser. To reach a remote host, forward port 5180 through SSH. Alternatively,
append the host's trusted private VPN IPv4 address in 100.64.0.0/10 to
the command to bind a second listener. Only use this option on a private,
encrypted VPN with access controls. Every reachable peer in that address
range can use the relay. The demo has no individual login. It serves the
page over HTTP. Keep secrets out of the preview and stop it with Ctrl+C.

For a trusted home LAN, pass `--lan` and the private IPv4 address assigned to
the host's network interface. Replace the example address in both places.

```sh
pnpm demo:internet /trusted/alpine.erofs --lan 192.168.1.25
```

Open `http://192.168.1.25:5180/` from the same subnet. Include the port.
This mode binds only that LAN address. Both the page and the WebSocket
relay check the local subnet. Any device on that subnet that can reach the
host can use the relay. The page uses plain HTTP, so avoid sensitive input.
Wi-Fi client isolation or a host firewall may still prevent access.

Try `curl https://api.github.com/zen` and `sudo apk update`. The first
invocation of curl may install it inside Alpine. The guest negotiates TLS.
The worker uses a same-origin WebSocket for each connection. The server
checks the TLS server name, resolves that name and connects to an approved
public IPv4 address. It cannot inspect encrypted HTTP paths. The panel
lists permitted names. Redirects require a listed destination too. No
plain HTTP, arbitrary ports, raw ICMP packets or UDP are forwarded. The preview
limits each TLS connection to 64 MiB total and three minutes. Each listener
allows 16 concurrent connections and 180 new connections per minute.
Reloading loses installed packages. The paired model gateway and internet
preview run separately.

On a Linux host with iputils at `/usr/bin/ping`, try `ping -c 3 github.com`.
The worker maps the guest's synthetic IP to a listed name. The host checks
the name, resolves a public IPv4 address and sends one ICMP echo with a
two-second wait. Only a successful host ping triggers an Unkernel echo
reply. The guest sees its synthetic address and measures the entire trip
through the browser and host. Guest packet sizes, payloads and TTL settings
stay in the guest. The listener permits four checks per second and four
outstanding checks. If ping is unavailable, blocked or rate limited, the
guest sees packet loss. HTTPS may still work.

### Optional general proxy

To enable outbound TLS
for a trusted deployment, add your own authenticated Wisp endpoint and
the exact hostnames needed by your provider and login flow. Replace every
example domain below.

```sh
pnpm demo /trusted/alpine.erofs /trusted/codex wss://proxy.example.org/wisp/ api.example.org login.example.org
```

The proxy handles guest egress. SSH forwarding handles client access to a
host. Use HTTPS or localhost. Set server-side destination and user policy.
Keep credentials out of argv, URLs, build assets and logs. The endpoint
and host list are visible to the app. No public proxy, account, model
access or host directory is supplied. Sessions inside a guest share files
and permissions. Treat the guest image and applications as trusted.

For your own app, use the same-origin `distro` and `tools` options.
The image server must support byte ranges. With a trusted SHA-256 digest
from the application, the launch looks like this.

```ts
const workspace = await createGuest({
  distro: '/images/alpine.erofs',
  memoryMiB: 1024,
  tools: [{ name: 'codex', url: '/tools/codex', sha256: expectedDigest }],
  proxy: { url: trustedWispURL, hosts: allowedDomains },
})
const id = await workspace.start({
  name: 'Review',
  argv: ['/tmp/potty-bin/codex'],
})
```

On a standalone host, enable explicit argv launches with `potty web
--allow-tasks`. The plugin gateway does not support this option. Interactive
shells can run installed programs directly. Each tool gets its own PTY.

## Verification and release limits

- `pnpm check` builds the packages and example and checks declarations and headless tests.
- `pnpm bench:sdk` and `pnpm bench:workspace` need a matching Chromium headless
  shell. Set `CHROME` to a trusted executable. These tests use synthetic state.
- After `pnpm build:sdk`, run `pnpm bench:agent /trusted/alpine.erofs /trusted/codex`.
  It checks the CLI version and simulates a Wisp endpoint in the worker.
  It never sends a model request.
- `pnpm bench:provider ALPINE_EROFS CODEX_ARM64 LIBCAP_APK BWRAP_APK`
  builds the workspace, pairs Chromium with the loopback gateway and
  supplies two synthetic Responses streams. The actual CLI must run
  a command inside Linux, send the result back and exit successfully.
  Only the final upstream fetch is replaced. No provider account is used.

### Optional live acceptance

Run the synthetic test above first. To make one billable request, pipe an
API key from your credential manager directly into the following command
after the workspace build. Use a disposable project key with a spending
limit. Replace every asset argument and MODEL. This path requires explicit
operator action. CI and the ordinary test commands never use it.

```sh
node testbench/provider-smoke.mjs --live ALPINE_EROFS CODEX_ARM64 LIBCAP_APK BWRAP_APK MODEL
```

This uses a fresh browser profile, no project mount, a fixed prompt and a
single request with tools removed. Codex will include its own instructions
and guest context. The check requires a completed reply, zero CLI exit and
a usage report. For a rehearsal without billing, use `--single` instead
of `--live` and omit MODEL and the key.

The gateway reports request and byte counts plus input and output tokens
from recognized final Responses events. Missing or oversized usage events
remain uncounted. Check `usageReports` before using totals. The provider
is authoritative for billing. The paired demo prints totals on Ctrl+C.

Linux x64 with Chromium 159 ran the React workspace, an offline remount,
a separate host origin, controller handoff and an Alpine guest with
Codex CLI 0.177.3, a sandboxed command and a synthetic model reply through
an authenticated gateway. A live paid API turn, real Wisp
deployment, physical SSH handoff and native Obsidian acceptance remain open.
The separate OpenCode experiments did not establish support. No Tauri or
editor-specific integration is included. Publish the
[corresponding source](../THIRD_PARTY.md#distribute-a-browser-guest-build) with
any guest build you distribute, because it includes the Linux kernel. The CLI and distro are separate inputs.
