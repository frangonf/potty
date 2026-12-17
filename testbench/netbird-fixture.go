//go:build js && wasm

// Test-only replacement for peer.go. Link two isolated wireguard-go IP
// stacks in memory, without a management connection or a host socket.
package main

import (
	"context"
	"io"
	"net"
	"net/http"
	"net/netip"

	"github.com/netbirdio/wireguard-go/tun"
	"github.com/netbirdio/wireguard-go/tun/netstack"
)

type fixture struct {
	*netstack.Net
	left, right tun.Device
}

func (f fixture) Dial(ctx context.Context, network, address string) (net.Conn, error) {
	return f.DialContext(ctx, network, address)
}
func (f fixture) Stop(context.Context) error {
	f.left.Close()
	return f.right.Close()
}
func (f fixture) lookup(name string) string {
	if name == "shell.potty.test" {
		return "100.99.0.2"
	}
	return ""
}

func forward(src, dst tun.Device) {
	buf := make([]byte, 65536)
	sizes := make([]int, 1)
	for {
		if _, err := src.Read([][]byte{buf}, sizes, 0); err != nil {
			return
		}
		if _, err := dst.Write([][]byte{buf[:sizes[0]]}, 0); err != nil {
			return
		}
	}
}

func (fixture) ListenTCP(string) (net.Listener, error) { return nil, io.EOF }
func (fixture) PottySelectExit(_ string) error         { return io.EOF }
func (fixture) identity() (string, error)              { return "fixture-private", nil }
func start(_ context.Context, _, _, _ string, _ func(string, string, int), _ bool) (peer, error) {
	left, local, err := netstack.CreateNetTUN([]netip.Addr{netip.MustParseAddr("100.99.0.1")}, nil, 1280)
	if err != nil {
		return nil, err
	}
	right, remote, err := netstack.CreateNetTUN([]netip.Addr{netip.MustParseAddr("100.99.0.2")}, nil, 1280)
	if err != nil {
		return nil, err
	}
	go forward(left, right)
	go forward(right, left)
	listener, err := remote.ListenTCPAddrPort(netip.MustParseAddrPort("100.99.0.2:8080"))
	if err != nil {
		return nil, err
	}
	go http.Serve(listener, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		io.WriteString(w, "private-net-ok\n")
	}))
	udp, err := remote.ListenUDPAddrPort(netip.MustParseAddrPort("100.99.0.2:9090"))
	if err != nil {
		return nil, err
	}
	go func() {
		b := make([]byte, 64)
		for {
			n, addr, err := udp.ReadFrom(b)
			if err != nil {
				return
			}
			udp.WriteTo(b[:n], addr)
		}
	}()
	return fixture{local, left, right}, nil
}

func (f fixture) status(target string) (map[string]any, error) {
	state := "Absent"
	if target == "100.99.0.2" {
		state = "Connected"
	}
	return map[string]any{"name": "guest.potty.test", "ip": "100.99.0.1", "management": true, "signal": true, "synced": true, "peers": 1, "connected": 1, "targetState": state}, nil
}
