//go:build js && wasm

package main

import (
	"context"
	"io"
	"strings"

	"github.com/google/uuid"
	"github.com/netbirdio/netbird/client/embed"
)

type browserPeer struct{ *embed.Client }

func start(ctx context.Context, managementURL, setupKey string) (peer, error) {
	lazy := false
	client, err := embed.New(embed.Options{
		ManagementURL: managementURL, SetupKey: setupKey, DeviceName: "potty-" + uuid.NewString()[:8],
		BlockInbound: true, DisableIPv6: true, LazyConnectionEnabled: &lazy, LogOutput: io.Discard,
	})
	if err != nil {
		return nil, err
	}
	if err := client.Start(ctx); err != nil {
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
	status, err := p.Status()
	if err != nil {
		return ""
	}
	for _, remote := range status.Peers {
		if strings.EqualFold(name, strings.TrimSuffix(remote.FQDN, ".")) {
			return remote.IP
		}
	}
	return ""
}
