//go:build !js

// Loopback-only test harness. The real signal and relay servers are test
// dependencies. A minimal management service provisions two synthetic peers.
package main

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync"
	"time"

	"github.com/coder/websocket"
	"github.com/golang/protobuf/proto"
	"github.com/netbirdio/netbird/encryption"
	relay "github.com/netbirdio/netbird/relay/server"
	"github.com/netbirdio/netbird/relay/server/listener/ws"
	pb "github.com/netbirdio/netbird/shared/management/proto"
	"github.com/netbirdio/netbird/shared/relay/auth"
	"github.com/netbirdio/netbird/shared/relay/auth/hmac"
	sp "github.com/netbirdio/netbird/shared/signal/proto"
	signal "github.com/netbirdio/netbird/signal/server"
	proxy "github.com/netbirdio/netbird/util/wsproxy/server"
	"github.com/sirupsen/logrus"
	"go.opentelemetry.io/otel"
	"golang.zx2c4.com/wireguard/wgctrl/wgtypes"
	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
)

type lab struct {
	pb.UnimplementedManagementServiceServer
	sync.Mutex
	key      wgtypes.Key
	addr     string
	token    *hmac.Token
	peers    [2]string
	scenario string
}

func must(e error) {
	if e != nil {
		panic(e)
	}
}

// The embedded client's Status call checks management health via this RPC.
func (l *lab) IsHealthy(context.Context, *pb.Empty) (*pb.Empty, error) {
	return &pb.Empty{}, nil
}

func (l *lab) GetServerKey(context.Context, *pb.Empty) (*pb.ServerKeyResponse, error) {
	return &pb.ServerKeyResponse{Key: l.key.PublicKey().String()}, nil
}

func (l *lab) enc(key string, msg proto.Message) (*pb.EncryptedMessage, error) {
	remote, err := wgtypes.ParseKey(key)
	if err != nil {
		return nil, err
	}
	body, err := encryption.EncryptMessage(remote, l.key, msg)
	return &pb.EncryptedMessage{WgPubKey: l.key.PublicKey().String(), Body: body}, err
}

func (l *lab) cfg() *pb.NetbirdConfig {
	return &pb.NetbirdConfig{
		Signal: &pb.HostConfig{Uri: l.addr, Protocol: pb.HostConfig_HTTPS},
		Relay: &pb.RelayConfig{
			Urls:           []string{"rels://" + l.addr},
			TokenPayload:   l.token.Payload,
			TokenSignature: l.token.Signature,
		},
	}
}

func ip(i int) string { return fmt.Sprintf("100.99.0.%d", i+1) }

// Simulate the far side of an exit without forwarding any traffic to the
// host. The target binds a documentation address for DNS, ICMP and HTTP.
// The client only learns the target's normal /32 and the default route,
// so the documentation address is reachable solely through the latter.
func (l *lab) peerConfig(i int) *pb.PeerConfig {
	address := ip(i) + "/16"
	if i == 1 && l.scenario == "subnet" {
		address = "10.44.0.53/24"
	}
	if i == 1 && (l.scenario == "exit" || l.scenario == "offered") {
		address = "203.0.113.42/24"
	}
	return &pb.PeerConfig{Address: address, Fqdn: fmt.Sprintf("peer%d.potty.test", i+1)}
}

var labToken = "lab." + base64.RawURLEncoding.EncodeToString([]byte(`{"aud":"potty-test"}`)) + ".synthetic"

func (l *lab) GetDeviceAuthorizationFlow(_ context.Context, m *pb.EncryptedMessage) (*pb.EncryptedMessage, error) {
	if l.scenario != "device" {
		return nil, status.Error(codes.Unimplemented, "disabled")
	}
	return l.enc(m.WgPubKey, &pb.DeviceAuthorizationFlow{ProviderConfig: &pb.ProviderConfig{
		Audience: "potty-test", ClientID: "potty", DeviceAuthEndpoint: "https://" + l.addr + "/device", TokenEndpoint: "https://" + l.addr + "/token",
	}})
}

func (l *lab) Login(_ context.Context, m *pb.EncryptedMessage) (*pb.EncryptedMessage, error) {
	l.Lock()
	defer l.Unlock()
	var req pb.LoginRequest
	remote, err := wgtypes.ParseKey(m.WgPubKey)
	if err != nil {
		return nil, err
	}
	if err = encryption.DecryptMessage(remote, l.key, m.Body, &req); err != nil {
		return nil, err
	}
	for i, s := range l.peers {
		valid := req.SetupKey == fmt.Sprintf("00000000-0000-4000-8000-00000000000%d", i+1)
		if i == 0 && l.scenario == "device" {
			valid = req.JwtToken == labToken
		}
		if valid && s == "" {
			l.peers[i] = m.WgPubKey
			fmt.Println("registered", i+1)
		}
		if l.peers[i] == m.WgPubKey {
			return l.enc(m.WgPubKey, &pb.LoginResponse{NetbirdConfig: l.cfg(), PeerConfig: l.peerConfig(i)})
		}
	}
	return nil, status.Error(codes.PermissionDenied, "registration required")
}

// Supplying no rules and no empty flag selects NetBird's legacy allow-all
// compatibility mode. Send the actual map and policies for each scenario.
func (l *lab) network(i int, peers [2]string) *pb.NetworkMap {
	m := &pb.NetworkMap{Serial: 1, PeerConfig: l.peerConfig(i), RoutesFirewallRulesIsEmpty: true}
	if l.scenario == "empty" {
		m.RemotePeersIsEmpty = true
		m.FirewallRulesIsEmpty = true
		return m
	}
	remote := ip(1 - i)
	m.RemotePeers = []*pb.RemotePeerConfig{{WgPubKey: peers[1-i], Fqdn: l.peerConfig(1 - i).Fqdn, AllowedIps: []string{remote + "/32"}}}
	if i == 0 && (l.scenario == "exit" || l.scenario == "offered") {
		m.Routes = []*pb.Route{{
			ID: "test-default", NetID: "test-exit", Network: "0.0.0.0/0", NetworkType: 1,
			Peer: peers[1], Metric: 100, Masquerade: true, SkipAutoApply: l.scenario == "offered",
		}}
	}
	if i == 0 && l.scenario == "subnet" {
		m.Routes = []*pb.Route{{ID: "lab-lan", NetID: "office", Network: "10.44.0.0/24", NetworkType: 1, Peer: peers[1], Metric: 100, Masquerade: true}}
	}
	direction := pb.RuleDirection_OUT
	if i == 1 {
		direction = pb.RuleDirection_IN
	}
	for _, proto := range []pb.RuleProtocol{pb.RuleProtocol_ICMP, pb.RuleProtocol_TCP, pb.RuleProtocol_UDP} {
		if proto == pb.RuleProtocol_ICMP && l.scenario == "no-icmp" {
			continue
		}
		m.FirewallRules = append(m.FirewallRules, &pb.FirewallRule{PeerIP: remote, Direction: direction, Action: pb.RuleAction_ACCEPT, Protocol: proto})
		if l.scenario == "publish" && proto == pb.RuleProtocol_TCP {
			reverse := pb.RuleDirection_IN
			if i == 1 {
				reverse = pb.RuleDirection_OUT
			}
			m.FirewallRules = append(m.FirewallRules, &pb.FirewallRule{PeerIP: remote, Direction: reverse, Action: pb.RuleAction_ACCEPT, Protocol: proto, Port: "8081"})
		}
	}
	return m
}

func (l *lab) Sync(m *pb.EncryptedMessage, stream pb.ManagementService_SyncServer) error {
	for {
		l.Lock()
		peers := l.peers
		l.Unlock()
		if peers[0] != "" && peers[1] != "" {
			i := 0
			if m.WgPubKey == peers[1] {
				i = 1
			} else if m.WgPubKey != peers[0] {
				return status.Error(codes.PermissionDenied, "unknown")
			}
			msg, err := l.enc(m.WgPubKey, &pb.SyncResponse{
				NetbirdConfig: l.cfg(),
				NetworkMap:    l.network(i, peers),
			})
			if err != nil {
				return err
			}
			fmt.Println("sync", i+1)
			if err := stream.Send(msg); err != nil {
				return err
			}
			if i == 0 && l.scenario == "exit" {
				// The test runner signals withdrawal after the first HTTP response.
				var command string
				if _, err := fmt.Fscanln(os.Stdin, &command); err != nil || command != "withdraw" {
					return status.Error(codes.Canceled, "test stopped")
				}
				updated := l.network(i, peers)
				updated.Serial++
				updated.Routes = nil
				msg, err := l.enc(m.WgPubKey, &pb.SyncResponse{NetbirdConfig: l.cfg(), NetworkMap: updated})
				if err != nil {
					return err
				}
				if err := stream.Send(msg); err != nil {
					return err
				}
			}
			<-stream.Context().Done()
			return nil
		}
		select {
		case <-stream.Context().Done():
			return nil
		case <-time.After(100 * time.Millisecond):
		}
	}
}

func main() {
	logrus.SetOutput(io.Discard)
	mux := http.NewServeMux()
	srv := httptest.NewUnstartedServer(mux)
	defer srv.Close()
	addr := srv.Listener.Addr().String()
	key, err := wgtypes.GeneratePrivateKey()
	must(err)
	secret, err := wgtypes.GenerateKey()
	must(err)
	token, err := hmac.NewTimedHMAC(string(secret[:]), 2*time.Minute).GenerateToken(sha256.New)
	must(err)
	grpcServer := grpc.NewServer()
	pb.RegisterManagementServiceServer(grpcServer, &lab{key: key, addr: addr, token: token, scenario: os.Args[3]})
	meter := otel.Meter("potty")
	sig, err := signal.NewServer(context.Background(), meter)
	must(err)
	sp.RegisterSignalExchangeServer(grpcServer, sig)
	r, err := relay.NewServer(relay.Config{
		Meter: meter, TLSSupport: true, ExposedAddress: addr,
		AuthValidator: auth.NewTimedHMACValidator(secret[:]),
	})
	must(err)
	proxyHandler := proxy.New(grpcServer).Handler()
	static := http.FileServer(http.Dir(os.Args[1]))
	mux.HandleFunc("/", func(w http.ResponseWriter, req *http.Request) {
		if os.Args[3] == "device" && req.Host == addr && req.Method == "POST" && req.Header.Get("Origin") == "https://"+addr {
			w.Header().Set("Content-Type", "application/json")
			if req.URL.Path == "/device" && req.FormValue("client_id") == "potty" {
				fmt.Fprintf(w, `{"verification_uri":"https://%s/verify","device_code":"test-device","user_code":"TEST-JOIN","interval":2,"expires_in":120}`, addr)
				return
			}
			if req.URL.Path == "/token" && req.FormValue("device_code") == "test-device" {
				fmt.Fprintf(w, `{"access_token":"%s","token_type":"Bearer","expires_in":300}`, labToken)
				return
			}
		}
		if req.Host != addr || req.Method != "GET" {
			http.Error(w, "invalid", 403)
			return
		}
		if (strings.HasPrefix(req.URL.Path, "/ws-proxy/") || req.URL.Path == "/relay") && req.Header.Get("Origin") != "https://"+addr {
			http.Error(w, "invalid origin", 403)
			return
		}
		if strings.HasPrefix(req.URL.Path, "/ws-proxy/") {
			fmt.Println(req.URL.Path)
			proxyHandler.ServeHTTP(w, req)
			return
		}
		if req.URL.Path == "/relay" {
			fmt.Println("relay")
			conn, err := websocket.Accept(w, req, nil)
			if err != nil {
				fmt.Println(err)
				return
			}
			tcp, err := net.ResolveTCPAddr("tcp", req.RemoteAddr)
			if err != nil {
				return
			}
			r.RelayAccept()(ws.NewConn(conn, tcp))
			return
		}
		if req.URL.Path == "/target.mjs" {
			w.Header().Set("Content-Type", "text/javascript")
			fmt.Fprint(w, `import './potty/wasm_exec.mjs'
    const go = new Go()
    const bytes = await (await fetch('/server.wasm')).arrayBuffer()
    const { instance } = await WebAssembly.instantiate(bytes, go.importObject)
    go.run(instance)`)
			return
		}
		if req.URL.Path == "/server.wasm" {
			http.ServeFile(w, req, os.Args[2])
			return
		}
		static.ServeHTTP(w, req)
	})
	srv.StartTLS()
	digest := sha256.Sum256(srv.Certificate().RawSubjectPublicKeyInfo)
	fmt.Println(srv.URL, base64.StdEncoding.EncodeToString(digest[:]))
	// Bound the listener's life even if the test runner disappears.
	time.Sleep(90 * time.Second)
}
