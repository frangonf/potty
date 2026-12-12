//go:build js && wasm

// Compiled beside NetBird's pinned embed client only in the temporary build.
// Keep its internal auth types and OAuth tokens on the Go side.
package embed

import (
	"context"
	"errors"
	"net/http"
	"net/url"
	"time"

	"github.com/netbirdio/netbird/client/internal/auth"
)

var errFlow = errors.New("device authorization unavailable")

type deviceHTTP struct{ ctx context.Context }

func (d deviceHTTP) Do(r *http.Request) (*http.Response, error) {
	if r.URL.Scheme != "https" || r.URL.User != nil || r.Method != "POST" {
		return nil, errFlow
	}
	r = r.Clone(d.ctx)
	r.Header.Set("js.fetch:credentials", "omit")
	r.Header.Set("js.fetch:redirect", "error")
	// A custom dialer would bypass the Go js/wasm Fetch transport.
	return (&http.Client{Transport: &http.Transport{}, Timeout: 15 * time.Second}).Do(r)
}

func (c *Client) PottyDeviceLogin(ctx context.Context, show func(string, string, int)) error {
	client, err := auth.NewAuth(ctx, c.config.PrivateKey, c.config.ManagementURL, c.config)
	if err != nil {
		return err
	}
	defer client.Close()
	flow, err := client.GetOAuthFlow(ctx, true, false, "")
	if err != nil {
		return err
	}
	device, ok := flow.(*auth.DeviceAuthorizationFlow)
	if !ok {
		return errFlow
	}
	device.HTTPClient = deviceHTTP{ctx}
	info, err := device.RequestAuthInfo(ctx)
	if err != nil {
		return err
	}
	uri, err := url.Parse(info.VerificationURI)
	if err != nil || uri.Scheme != "https" || uri.Hostname() == "" || uri.User != nil || info.UserCode == "" || len(info.UserCode) > 64 || info.ExpiresIn <= 0 || info.ExpiresIn > 86400 || info.Interval < 0 || info.Interval > 3600 {
		return errFlow
	}
	if info.Interval == 0 {
		info.Interval = 5
	}
	show(uri.String(), info.UserCode, info.ExpiresIn)
	token, err := device.WaitToken(ctx, info)
	if err != nil {
		return err
	}
	c.jwtToken = token.GetTokenToUse()
	return nil
}
