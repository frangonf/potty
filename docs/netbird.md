# Run Linux on NetBird from a static site

Potty runs Linux, the terminal and a NetBird peer inside the browser.
The static site includes a 58 MiB NetBird peer and a 4 MiB Alpine image
before compression. The page loads the peer only when you choose **Join
network**. The exit-node option loads Alpine. Offline and private-only
sessions keep the small base shell.
The browser needs WebAssembly JSPI. Use current Chromium for the first test.

```text
Trusted HTTPS origin ── static files ──► browser tab
                                        │
                           React workspace and sessions
                                        │
                             guest worker (session SDK)
                             Ghostty + Unkernel Linux
                                        │ NetBackend
                               @potty/unkernel-netbird
                                        │ browser socket API
                                 @potty/netbird
                                        │ worker messages
                              NetBird Go WASM worker
                                        │ secure WebSockets
                       ┌────────────────┴─────────────────┐
               NetBird management + signal          NetBird relay
                registration and discovery          WireGuard data
                                                          │
                                                  authorized peer
                                                          │
                                            routed LAN or internet exit
```

See the [integration decision](netbird-architecture.md) for the packet
experiment and the boundary between the two libraries.

## Build and preview

From the checkout in a [devenv shell](development.md), run the following.

```sh
pnpm build:netbird
python3 -m http.server 5197 --bind 127.0.0.1 --directory dist/netbird
```

The build uses Unkernel's `fetchDistro` for the matching Alpine release
and checks its SHA-256 against [the pinned image](../apps/workspace/src/alpine.ts).
The image cache defaults to `dist/unkernel-cache/` or `UNKERNEL_CACHE_DIR`.
Keep this build private pending redistribution review, including the
Alpine packages. Serve `potty/alpine.erofs` as a regular static file.
The worker verifies it before using the setup key. No HTTP Range support
is required for this image.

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
   **Close guest** ends the test. The offline guest uses BusyBox.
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
5. Expand **NetBird** in the sidebar. Check the assigned IP, DNS name,
   management, signal and peer counts. In [NetBird Cloud](https://app.netbird.io/peers),
   clear the User Devices and Servers filters, refresh the list and click
   the monitor-with-a-dot button next to Refresh. The [dashboard separates
   browser peers](https://github.com/netbirdio/dashboard/blob/d369fe7f4725d7b093d7fa0308020d538557d1ad/src/modules/peers/PeersTable.tsx#L379-L402).
   The button appears only when the current view includes a browser peer.
6. Try the commands below with a permitted peer name or private IPv4
   address and an existing HTTP health endpoint. ICMP and TCP need their
   own policy permissions.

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

## More sign-in and DNS options

The default identity is temporary. For a trusted browser origin, use
**Save on this browser** with a non-ephemeral registration. After disconnect,
choose **Unlock saved peer** and use the same passphrase and management URL.
Forgetting a saved peer removes only this browser's encrypted key. Remove the
peer in the dashboard to revoke it. An alternative **Sign in with device code**
requires a provider that accepts the browser's device grant requests. Check the
verification domain before using a code. See [SDK limitations](../packages/netbird/README.md#interactive-login).

For a routed LAN, distribute the subnet to the browser group. Check
**Routed subnets** in the status panel. Set **Private DNS** before joining
to resolve a domain through a private resolver on that network.

## Try an internet exit

The static site can use an existing [NetBird exit node](https://docs.netbird.io/use-cases/remote-access/exit-nodes).
The Linux guest shares its internet connection. Other tabs and applications
keep their existing network settings. The exit machine runs NetBird and
needs no Potty software. You can host the static files separately.

These steps use an IPv4 default route. [NetBird v0.86.0](https://github.com/netbirdio/netbird/releases/tag/v0.86.0)
also supports named exit nodes in the management API. Existing routes
remain separate. The loopback test exercises exit selection and withdrawal
with synthetic default routes. Named exit nodes still need an operator test.

1. Choose an authorized, always-on NetBird peer with internet access.
   In **Peers**, select that machine and choose **Add Exit Node**. Distribute
   the IPv4 default route (`0.0.0.0/0`) only to a dedicated browser group.
   Leave **Masquerade** on. Enable **Auto Apply** or choose the offered
   route in the status panel once connected. Select **Off** to stop public access.
2. Allow ICMP from the browser group to the exit peer's group. Review
   existing policies. A default route can also expose networks reachable
   from the exit. For internet-only use, enable **Block LAN access** on a
   dedicated exit and [review its network isolation](https://docs.netbird.io/manage/networks/how-routing-peers-work).
   Check for other users of that peer before changing shared settings.
3. Open the updated site in a new tab. Use a fresh ephemeral one-off key
   assigned to the browser group. Select **Use NetBird exit node** before
   joining. Choose a trusted public IPv4 DNS resolver reachable from the
   exit. The form suggests `1.1.1.1`. Every process in the guest gets the
   same access.
4. Wait for **Exit via** and the routing peer's NetBird IP. This indicates
   a connected peer with the default route installed. **Waiting for exit
   node** means public access is blocked. Check **Temporary peers**, the
   browser peer's group, distribution, Auto Apply and the ICMP policy.
   You can correct the assignment with the guest still open.
5. In the new guest, `cat /etc/alpine-release` should print `3.24.4`.
   Expand **Check public IP** to see a command you can run in the shell.
   The page makes no automatic IP-check request.
   Check an address first, then a DNS name. For a stronger test, use an
   approved HTTPS endpoint that reports the caller's IP and compare it with
   the exit's known public address. A blocked echo reply alone cannot
   diagnose HTTP or DNS failure.

```sh
ping -c 3 1.1.1.1
ping -c 3 github.com
ip=$(busybox wget -T 12 -O - https://api.ipify.org) && echo "$ip"
```

The last command contacts an external IP-check service. Use it only if
appropriate for your network. Capturing the output first keeps the progress
meter from overwriting the address. Alpine includes a CA bundle and a
TLS client that verifies the certificate. If you see `TLS certificate
validation not implemented`, you are likely in the base BusyBox guest.
Keep that tab open for any work in progress. Start the updated site in
a separate tab with an exit enabled and a fresh key. Verify the group
assignment of the new temporary peer. Existing tabs keep their old image.

The resolver and the exit can observe DNS
queries. Potty uses ordinary DNS over the tunnel to the configured resolver.
It checks exact peer names locally first, skips single labels and the
browser peer's own DNS zone, and rejects private answers from public DNS.
Use IPs for other private resources. Custom split DNS is unsupported.

To end the test, disconnect the disposable guest and remove any test-only
route and policy in NetBird. Keep unrelated routes and policies in place.

## Diagnose a missing peer or unanswered ping

`ip addr` shows Linux's virtual Ethernet address, usually `10.0.2.15`.
The NetBird interface belongs to the browser worker. Use the sidebar
for its address. No `wt0` interface is created in Linux.

Keep the tab open. Enter a ping command in the terminal, then wait a few
seconds for the status panel to update. The panel reads NetBird status
and the last guest ping. It does not send extra pings.

| Observation                                           | Next check                                                                                                                                                                                                                                                                                |
| ----------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Management rejected                                   | Confirm the management origin and the key's validity and usage in the same account.                                                                                                                                                                                                       |
| No setup-key use recorded                             | Refresh Setup Keys and check the account and key. NetBird [increments usage during registration](https://github.com/netbirdio/netbird/blob/238c80ebf915cd3492dd06eac0d2db18592d8590/management/server/peer.go#L940-L954). A shell alone cannot confirm which account registered the peer. |
| Management offline or map pending                     | Check the browser's connection to management, signal and peer approval. An old map can be stale.                                                                                                                                                                                          |
| Map synced, no peers or no direct peer for the target | Check both devices belong to the same network, the setup key's groups and the applicable policy. A routed LAN destination can be absent from the direct peer list.                                                                                                                        |
| Idle or Connecting                                    | Verify the target is online and both peers can reach their NetBird relays.                                                                                                                                                                                                                |
| Connected, no echo reply                              | Verify the group policy permits [ICMP](https://docs.netbird.io/manage/dns/troubleshooting) to the target and the target accepts it. Check an existing permitted application separately.                                                                                                   |

Do not send keys, full management responses or network inventories to
diagnose connection issues. The sidebar counts include peers visible to
this browser client, which can differ from the account-wide peer count.

## Limits

The [SDK adapter](../packages/netbird/README.md) supports outbound private
IPv4 TCP, UDP, ping and exact peer DNS names. Use IPs for routed subnets.
The guest reserves `10.0.2.0/24`. NetBird's browser connection uses
[encrypted relayed traffic](https://docs.netbird.io/manage/peers/browser-client/architecture).
Public IPv4 requires opting in at enrollment and an active NetBird exit.
There is no host proxy or direct internet fallback. Inbound is off by default.

### Publish a guest service

Configure a NetBird TCP policy from a trusted source group to this browser
peer on a single port. Open **Publish a guest service** before joining and
enter the same port. Start your authenticated service on that port on Linux
loopback. Connect from the authorized peer using the **NetBird** IP shown
in the panel. This grants access to whichever process owns the guest port.
Disconnect to stop publishing. Keep the port field blank for outbound-only
guests. The [adapter](../packages/unkernel-netbird/README.md#publish-a-guest-service)
also supports remapping and explicit listener shutdown.
The Node internet preview and the static NetBird workspace are independent.
A new browser tab cannot resume the previous tab's Linux processes.

## Measure the browser path

Run `CHROME=/path/to/chromium pnpm bench:netbird-performance` in the
development environment. The benchmark uses fresh browser state and two
real WASM clients with loopback management, signal and relay. It uses no
tenant credentials or internet data path. Example on this Linux host,
Chromium 159.0.8154.6, one run on 2026-12-12:

| Observation                                          | Result                   |
| ---------------------------------------------------- | ------------------------ |
| Join click to shell prompt and test target ready     | 1,339 ms                 |
| Join click to observing one connected peer           | 1,357 ms                 |
| Three 4 MiB guest downloads                          | 1,826 / 1,454 / 1,384 ms |
| End-to-end throughput                                | 2.19 / 2.75 / 2.89 MiB/s |
| Client WASM linear memory before and after downloads | 41 / 58.5 MiB            |

Each download is timed from Enter to the verified byte count in the terminal.
This includes the guest shell, HTTP setup, encrypted relay, terminal updates
and browser automation. Startup excludes page navigation. Both readiness
times include observer latency. The memory samples use the Go WASM instance's
linear memory buffer. They exclude the guest, other workers, JS heaps and
browser allocations. These samples cannot establish peak RAM, sustained
throughput or WAN performance. Rerun on target devices before setting budgets.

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
  through WireGuard. It tests a rejected key, a synced empty map, explicit
  TCP and UDP access with ICMP withheld, and a policy permitting all three
  protocols. An additional map gives the client a default route. The
  second worker answers ICMP, DNS, HTTP and HTTPS at a documentation
  address outside the advertised peer subnet. The Alpine guest must
  reject the target's untrusted certificate, then print the complete
  response when the synthetic certificate is trusted for that command.
  The test verifies access stops
  after route withdrawal and that an offered exit without Auto Apply
  stays inactive until selected. A separate private network checks DNS
  and HTTP behind an installed subnet route. No account credentials or installed NetBird client
  are used. The fixture never forwards traffic to the internet.

Both tests build from pinned sources and need internet access at build
time. The relay test loads a test certificate in a disposable browser
profile. Its server and target are in `dist/netbird-lab/`, outside the
site. Keep that test build private. Upstream licenses the signal and
relay server packages under [AGPLv3](https://github.com/netbirdio/netbird/blob/238c80ebf915cd3492dd06eac0d2db18592d8590/LICENSE).

The synthetic management service implements only the registration and
network map needed for this test. Real account login, policy enforcement,
peer approval, relay failover, routed LAN access and external egress
through a masquerading exit require separate operator acceptance.
