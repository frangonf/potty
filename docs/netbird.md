# Run Linux on NetBird from a static site

Potty runs Linux, the terminal and a NetBird peer inside the browser.
A static host serves about 73 MiB of assets before compression. The page
loads the optional 57 MiB peer only when you choose **Join network**.
The browser needs WebAssembly JSPI. Use current Chromium for the first test.

```text
Trusted HTTPS origin ── static files ──► browser tab
                                        │
                           React workspace and sessions
                                        │
                                  dedicated worker
                           ┌────────────┴────────────┐
                           │ Ghostty + Unkernel Linux │
                           │      TCP / UDP / ping    │
                           │     NetBird Go WASM      │
                           └────────────┬────────────┘
                                        │ secure WebSockets
                       ┌────────────────┴─────────────────┐
               NetBird management + signal          NetBird relay
                registration and discovery          WireGuard data
                                                          │
                                                  authorized peer
                                                          │
                                               optional routed LAN
```

## Build and preview

From the checkout in a [devenv shell](development.md), run the following.

```sh
pnpm build:netbird
python3 -m http.server 5197 --bind 127.0.0.1 --directory dist/netbird
```

Open [the preview](http://127.0.0.1:5197/). If the checkout is on your SSH
host, forward its loopback port from your workstation with
`ssh -N -L 5197:127.0.0.1:5197 user@host`. This tunnel serves the preview
files. The browser connects to NetBird itself.

For a permanent private deployment, serve only `dist/netbird/` at a trusted
HTTPS origin. Subdirectories work. Serve `.mjs` as JavaScript and `.wasm`
as `application/wasm`. Update the whole directory together. Avoid analytics
and third-party scripts. Protect the origin like a VPN client installer.
Review third-party notices and redistribution terms before publishing.
The page hides key entry on plain LAN HTTP and inside frames.

## Join a network

1. **Start offline** first to check your browser. Run `uname -a`.
   **Close guest** ends the test. The browser guest uses BusyBox.
2. In NetBird create a dedicated group. Limit it to the destination and
   protocols you intend to use. Check any broad default policies.
   For a LAN resource, configure a routing peer and distribute the route
   to this group. A private IP alone cannot create a route.
3. Create a [one-off setup key with ephemeral peers enabled](https://docs.netbird.io/manage/peers/register-machines-using-setup-keys).
   Select the restricted group. Verify the management URL **before**
   entering the key. NetBird Cloud uses `https://api.netbird.io`.
   Self-hosted deployments need an HTTPS management origin, browser-accessible
   secure WebSockets for management and signal, and a reachable NetBird relay.
4. Paste the key directly into the page and choose **Join network**.
   Potty clears the field on submit. Every program in that guest can use
   the peer's network access. The key stays out of Linux and the static files.
   Never put a setup key in source, shell commands, links or chat.
5. Look for a new `potty-` device in NetBird. Try the commands below
   with a permitted peer name or private IPv4 address and an existing
   HTTP health endpoint. ICMP and TCP need their own policy permissions.

```sh
ping -c 2 peer.example
busybox wget -T 10 -O - http://peer.example:8080/health
```

Use **New shell** to run another process with the same peer.
**Detach** preserves a shell in this tab. **Disconnect**, reloading or
closing the page destroys all guest sessions and the in-memory identity.
NetBird removes an ephemeral peer after its offline grace period. A
failed or cancelled join can consume a key. Check the dashboard before
retrying and remove any unwanted peer there.

## Limits

The [SDK adapter](../packages/netbird/README.md) supports outbound private
IPv4 TCP, UDP, ping and exact peer DNS names. Use IPs for routed subnets.
The guest reserves `10.0.2.0/24`. NetBird's browser connection uses
[encrypted relayed traffic](https://docs.netbird.io/manage/peers/browser-client/architecture).
There is no public internet fallback or inbound listener in this build.
The Node internet preview and the static NetBird workspace are independent.
A new browser tab cannot resume the previous tab's Linux processes.

## Verify the browser path

Set `CHROME` to a JSPI-capable Chromium executable in the development shell.

- `pnpm bench:netbird` checks the UI and isolated network stacks. It
  intercepts the first production management dial before registration.
- `pnpm bench:netbird-relay` starts two real NetBird WASM clients in
  separate Chromium workers. A temporary loopback HTTPS server supplies
  a synthetic two-peer management map, the upstream signal service and
  an upstream relay with a short-lived HMAC token. The production Potty
  guest uses its actual join form. The other worker listens on its
  userspace network. The test checks ping, HTTP by peer name and UDP
  through WireGuard. No credentials or installed NetBird client are used.

Both tests build from pinned sources and need internet access at build
time. The relay test loads a test certificate in a disposable browser
profile. Its server and target are in `dist/netbird-lab/`, outside the
site. Keep that test build private. Upstream licenses the signal and
relay server packages under [AGPLv3](https://github.com/netbirdio/netbird/blob/6dc02fd5dc4a5d092b94c35e94ccb9aeed4e17e6/LICENSE).

The synthetic management service implements only the registration and
network map needed for this test. Real account login, policy enforcement,
peer approval, relay failover and routed LAN access require separate
operator acceptance.
