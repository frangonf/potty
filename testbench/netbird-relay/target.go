//go:build js && wasm

// Test peer for outbound flows and opt-in reverse guest connections.
package main

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"encoding/pem"
	"fmt"
	"io"
	"math/big"
	"net"
	"net/http"
	"syscall/js"
	"time"

	"github.com/miekg/dns"
	"github.com/netbirdio/netbird/client/embed"
)

func serveDNS(c *embed.Client) {
	resolver, err := c.ListenUDP(":53")
	if err != nil {
		panic(err)
	}
	go func() {
		var buf [512]byte
		for {
			n, addr, err := resolver.ReadFrom(buf[:])
			if err != nil {
				return
			}
			var question, answer dns.Msg
			if question.Unpack(buf[:n]) != nil || len(question.Question) != 1 {
				continue
			}
			answer.SetReply(&question)
			name := question.Question[0].Name
			address := map[string]string{"www.example.com.": "203.0.113.42", "git.office.test.": "10.44.0.53"}[name]
			if address == "" {
				continue
			}
			record, err := dns.NewRR(name + " 30 IN A " + address)
			if err != nil {
				panic(err)
			}
			answer.Answer = []dns.RR{record}
			packet, err := answer.Pack()
			if err != nil {
				panic(err)
			}
			resolver.WriteTo(packet, addr)
		}
	}()
}

// Generate a fresh test-only identity in the isolated target worker.
func serveTLS(c *embed.Client) []byte {
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		panic(err)
	}
	cert := &x509.Certificate{
		SerialNumber: big.NewInt(1), DNSNames: []string{"www.example.com"},
		NotBefore: time.Now().Add(-time.Hour), NotAfter: time.Now().Add(time.Hour),
		BasicConstraintsValid: true, IsCA: true,
		KeyUsage: x509.KeyUsageDigitalSignature | x509.KeyUsageCertSign,
	}
	der, err := x509.CreateCertificate(rand.Reader, cert, cert, &key.PublicKey, key)
	if err != nil {
		panic(err)
	}
	listener, err := c.ListenTCP(":443")
	if err != nil {
		panic(err)
	}
	secure := tls.NewListener(listener, &tls.Config{
		Certificates: []tls.Certificate{{Certificate: [][]byte{der}, PrivateKey: key}},
		MinVersion:   tls.VersionTLS12,
	})
	go http.Serve(secure, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		io.WriteString(w, "203.0.113.17")
	}))
	return pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der})
}

func main() {
	c, err := embed.New(embed.Options{
		ManagementURL: js.Global().Get("location").Get("origin").String(),
		DeviceName:    "potty-test-target",
		SetupKey:      "00000000-0000-4000-8000-000000000002",
		DisableIPv6:   true, LogOutput: io.Discard,
	})
	if err != nil {
		panic(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	if err = c.Start(ctx); err != nil {
		panic(err)
	}
	listener, err := c.ListenTCP(":8080")
	if err != nil {
		panic(err)
	}
	udp, err := c.ListenUDP(":9090")
	if err != nil {
		panic(err)
	}
	go func() {
		b := make([]byte, 64)
		for {
			n, addr, err := udp.ReadFrom(b)
			if err != nil {
				return
			}
			if string(b[:n]) == "hello\n" {
				udp.WriteTo([]byte("netbird-udp-ok\n"), addr)
			}
		}
	}()
	serveDNS(c)
	fixtureCert := serveTLS(c)
	fmt.Println("target listening")
	http.Serve(listener, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/payload" {
			// Send a bounded, reproducible body without buffering a second copy.
			w.Header().Set("Content-Length", "4194304")
			block := make([]byte, 32768)
			for range 128 {
				if _, err := w.Write(block); err != nil {
					return
				}
			}
			return
		}
		if r.URL.Path == "/visit" {
			transport := &http.Transport{DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
				return c.Dial(ctx, "tcp4", "100.99.0.1:8081")
			}, DisableKeepAlives: true}
			req, _ := http.NewRequestWithContext(r.Context(), "GET", "http://100.99.0.1:8081/", nil)
			res, err := transport.RoundTrip(req)
			if err != nil {
				http.Error(w, "guest unreachable", 502)
				return
			}
			defer res.Body.Close()
			io.Copy(w, io.LimitReader(res.Body, 1024))
			return
		}
		if r.URL.Path == "/fixture.pem" {
			w.Write(fixtureCert)
			return
		}
		if r.Host == "www.example.com:8080" {
			io.WriteString(w, "netbird-exit-ok\n")
			return
		}
		io.WriteString(w, "netbird-relay-ok\n")
	}))
}
