//go:build js && wasm

package main

import (
	"context"
	"io"
	"net/netip"
	"sort"
	"strings"

	"github.com/google/uuid"
	"github.com/netbirdio/netbird/client/embed"
	"github.com/netbirdio/netbird/route"
	"golang.zx2c4.com/wireguard/wgctrl/wgtypes"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
)

type browserPeer struct{ *embed.Client }

func (p browserPeer) identity() (string, error) {
	cfg, err := p.GetConfig()
	return cfg.PrivateKey, err
}

func start(ctx context.Context, managementURL, setupKey, privateKey string, show func(string, string, int), inbound bool) (peer, error) {
	if show != nil {
		generated, err := wgtypes.GeneratePrivateKey()
		if err != nil {
			return nil, err
		}
		privateKey = generated.String()
	}
	lazy := false
	client, err := embed.New(embed.Options{
		ManagementURL: managementURL, SetupKey: setupKey, PrivateKey: privateKey, DeviceName: "potty-" + uuid.NewString()[:8],
		BlockInbound: !inbound, BlockLANAccess: true, DisableIPv6: true, LazyConnectionEnabled: &lazy, LogOutput: io.Discard,
	})
	if err != nil {
		return nil, err
	}
	if show != nil {
		if err := client.PottyDeviceLogin(ctx, show); err != nil {
			return nil, errDevice
		}
	}
	if err := client.Start(ctx); err != nil {
		switch status.Code(err) {
		case codes.PermissionDenied, codes.Unauthenticated:
			return nil, errRejected
		}
		return nil, err
	}
	return browserPeer{client}, nil
}

// Status reflects both the legacy network map and the components envelope.
// Return only the matching address. Never export the full sync response.
func (p browserPeer) lookup(name string) string {
	if name == "" {
		return ""
	}
	status := p.PottySnapshot()
	for _, remote := range status.Peers {
		if strings.EqualFold(name, strings.TrimSuffix(remote.FQDN, ".")) {
			return remote.IP
		}
	}
	return ""
}

// Expose only this identity, aggregate counts and the last guest ping's
// destination state. The sync response and peer inventory stay in Go.
func (p browserPeer) status(target string) (map[string]any, error) {
	s := p.PottySnapshot()
	routes := p.PottyRoutes()
	exits := make([]string, 0)
	subnets := make([]string, 0)
	for id, group := range routes {
		for _, r := range group {
			if r.Network.String() == "0.0.0.0/0" {
				exits = append(exits, string(id))
				break
			}
		}
	}
	activeID := ""
	dest, _ := netip.ParseAddr(target)
	addr, _, _ := strings.Cut(s.LocalPeerState.IP, "/")
	connected := 0
	state := "Absent"
	exitIP := ""
	for _, remote := range s.Peers {
		if remote.ConnStatus == embed.PeerStatusConnected {
			connected++
			// NetBird records this prefix on the selected peer only after
			// installing the WireGuard allowed IP. Offered routes do not count.
			if _, ok := remote.GetRoutes()["0.0.0.0/0"]; ok {
				exitIP = remote.IP
				for _, id := range exits {
					for _, r := range routes[route.NetID(id)] {
						if r.Peer == remote.PubKey && r.Network.String() == "0.0.0.0/0" {
							activeID = id
						}
					}
				}
			}
			for prefix := range remote.GetRoutes() {
				subnet, err := netip.ParsePrefix(prefix)
				if err != nil || !subnet.Addr().Is4() || subnet.Bits() == 0 {
					continue
				}
				subnets = append(subnets, prefix)
				if state == "Absent" && subnet.Contains(dest) {
					state = "Routed"
				}
			}
		}
		if target != "" && remote.IP == target {
			state = remote.ConnStatus.String()
		}
	}
	sort.Strings(exits)
	sort.Strings(subnets)
	list := func(names []string) []any {
		out := make([]any, len(names))
		for i, s := range names {
			out[i] = s
		}
		return out
	}
	// Startup can succeed before the first network map arrives.
	synced := len(s.Peers) > 0
	if !synced {
		update, err := p.GetLatestSyncResponse()
		synced = err == nil && update != nil
	}
	return map[string]any{
		"ip": addr, "name": s.LocalPeerState.FQDN,
		"management": s.ManagementState.Connected, "signal": s.SignalState.Connected,
		"synced": synced, "peers": len(s.Peers), "connected": connected,
		"targetState": state, "exitIP": exitIP, "exitID": activeID, "exits": list(exits), "subnets": list(subnets),
	}, nil
}
