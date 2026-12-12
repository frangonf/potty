//go:build js && wasm

// Only the synthetic target listens. The Potty worker stays outbound-only.
package main

import (
	"context"
	"fmt"
	"io"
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
			if question.Unpack(buf[:n]) != nil || len(question.Question) != 1 || question.Question[0].Name != "www.example.com." {
				continue
			}
			answer.SetReply(&question)
			record, err := dns.NewRR("www.example.com. 30 IN A 203.0.113.42")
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
	fmt.Println("target listening")
	http.Serve(listener, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Host == "www.example.com:8080" {
			io.WriteString(w, "netbird-exit-ok\n")
			return
		}
		io.WriteString(w, "netbird-relay-ok\n")
	}))
}
