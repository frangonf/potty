//go:build js && wasm

package embed

import (
	"errors"
	"github.com/netbirdio/netbird/client/internal/peer"
	"github.com/netbirdio/netbird/route"
)

// Reading the recorder does not launch a new management probe for each
// lookup, ping, or connection. The engine updates it independently.
func (c *Client) PottySnapshot() peer.FullStatus { return c.recorder.GetFullStatus() }

func (c *Client) PottyRoutes() map[route.NetID][]*route.Route {
	e, err := c.getEngine()
	if err != nil || e.GetRouteManager() == nil {
		return nil
	}
	return e.GetRouteManager().GetClientRoutesWithNetID()
}

func (c *Client) PottySelectExit(id string) error {
	e, err := c.getEngine()
	if err != nil {
		return err
	}
	manager := e.GetRouteManager()
	if manager == nil {
		return ErrEngineNotStarted
	}
	var exits []route.NetID
	for name, group := range manager.GetClientRoutesWithNetID() {
		for _, r := range group {
			if r.Network.String() != "0.0.0.0/0" {
				continue
			}
			if id != "" && string(name) == id {
				return manager.SelectRoutes([]route.NetID{name}, true)
			}
			exits = append(exits, name)
			break
		}
	}
	if id != "" {
		return errors.New("unknown exit")
	}
	if len(exits) == 0 {
		return nil
	}
	return manager.DeselectRoutes(exits)
}
