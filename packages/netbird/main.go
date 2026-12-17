//go:build js && wasm

// This entry point runs once per dedicated Potty guest worker.
package main

import (
	"context"
	"errors"
	"io"
	"net"
	"strconv"
	"syscall/js"
	"time"
)

var errDevice = errors.New("device login failed")
var errRejected = errors.New("enrollment rejected")

type peer interface {
	identity() (string, error)
	ListenTCP(string) (net.Listener, error)
	PottySelectExit(string) error
	Dial(context.Context, string, string) (net.Conn, error)
	lookup(string) string
	status(string) (map[string]any, error)
	Stop(context.Context) error
}

// All calls that can park a goroutine must return to the JS event loop.
// Keep errors (including authentication responses) on the Go side.
func async(call func([]js.Value) (any, error)) js.Func {
	return js.FuncOf(func(_ js.Value, args []js.Value) any {
		executor := js.FuncOf(func(_ js.Value, callbacks []js.Value) any {
			go func() {
				value, err := call(args)
				if err != nil {
					var dnsErr *net.DNSError
					if errors.As(err, &dnsErr) && dnsErr.IsNotFound {
						callbacks[1].Invoke("NB_NXDOMAIN")
					} else if errors.Is(err, errDevice) {
						callbacks[1].Invoke("NB_DEVICE")
					} else if errors.Is(err, errRejected) {
						callbacks[1].Invoke("NB_REJECTED")
					} else {
						callbacks[1].Invoke("NetBird operation failed")
					}
					return
				}
				callbacks[0].Invoke(value)
			}()
			return nil
		})
		defer executor.Release()
		return js.Global().Get("Promise").New(executor)
	})
}

func stream(conn net.Conn) map[string]any {
	var eof bool
	read := async(func(_ []js.Value) (any, error) {
		if eof {
			return nil, nil
		}
		buf := make([]byte, 65536)
		n, err := conn.Read(buf)
		if errors.Is(err, io.EOF) {
			eof = true
			if n == 0 {
				return nil, nil
			}
		} else if err != nil {
			return nil, err
		}
		bytes := js.Global().Get("Uint8Array").New(n)
		js.CopyBytesToJS(bytes, buf[:n])
		return bytes, nil
	})
	write := async(func(a []js.Value) (any, error) {
		buf := make([]byte, a[0].Length())
		js.CopyBytesToGo(buf, a[0])
		n, err := conn.Write(buf)
		if err == nil && n != len(buf) {
			err = io.ErrShortWrite
		}
		return nil, err
	})
	end := async(func(_ []js.Value) (any, error) {
		w, ok := conn.(interface{ CloseWrite() error })
		if !ok {
			return nil, errors.New("half close unsupported")
		}
		return nil, w.CloseWrite()
	})
	var closeConn js.Func
	closeConn = js.FuncOf(func(_ js.Value, _ []js.Value) any {
		go conn.Close()
		read.Release()
		write.Release()
		end.Release()
		closeConn.Release()
		return nil
	})
	return map[string]any{"read": read, "write": write, "end": end, "close": closeConn}
}

func ping(p peer, ip string, timeout time.Duration) bool {
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()
	conn, err := p.Dial(ctx, "ping4", ip)
	if err != nil {
		return false
	}
	defer conn.Close()
	deadline, _ := ctx.Deadline()
	if conn.SetDeadline(deadline) != nil {
		return false
	}
	// wireguard-go's ping endpoint supplies the identifier and checksum.
	if _, err = conn.Write([]byte{8, 0, 0, 0, 0, 0, 0, 1}); err != nil {
		return false
	}
	var reply [1500]byte
	n, err := conn.Read(reply[:])
	if err != nil || n < 8 {
		return false
	}
	offset := 0
	if reply[0]>>4 == 4 {
		offset = int(reply[0]&15) * 4
	}
	return n >= offset+8 && reply[offset] == 0 && reply[offset+1] == 0 && reply[offset+7] == 1
}

// Use a literal resolver address on the same userspace network as the
// guest. Both UDP queries and truncated-response TCP retries stay there.
func resolve(p peer, name, server string) (string, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	resolver := net.Resolver{
		PreferGo: true,
		Dial: func(ctx context.Context, network, _ string) (net.Conn, error) {
			return p.Dial(ctx, network+"4", net.JoinHostPort(server, "53"))
		},
	}
	ips, err := resolver.LookupIP(ctx, "ip4", name+".")
	if err != nil || len(ips) == 0 {
		return "", err
	}
	return ips[0].String(), nil
}

func join(a []js.Value) (any, error) {
	timeout := 40 * time.Second
	var show func(string, string, int)
	if a[3].Type() == js.TypeFunction {
		timeout = 10 * time.Minute
		show = func(url, code string, expires int) { a[3].Invoke(url, code, expires) }
	}
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()
	p, err := start(ctx, a[0].String(), a[1].String(), a[2].String(), show, a[4].Bool())
	if err != nil {
		return nil, err
	}
	return map[string]any{
		"listen": async(func(a []js.Value) (any, error) {
			ln, err := p.ListenTCP(":" + strconv.Itoa(a[0].Int()))
			if err != nil {
				return nil, err
			}
			accept := async(func(_ []js.Value) (any, error) {
				conn, err := ln.Accept()
				if err != nil {
					return nil, err
				}
				return stream(conn), nil
			})
			var stop js.Func
			stop = js.FuncOf(func(_ js.Value, _ []js.Value) any {
				go ln.Close()
				accept.Release()
				stop.Release()
				return nil
			})
			return map[string]any{"accept": accept, "close": stop}, nil
		}),
		"selectExit": async(func(a []js.Value) (any, error) { return nil, p.PottySelectExit(a[0].String()) }),
		"identity":   async(func(_ []js.Value) (any, error) { return p.identity() }),
		"dial": async(func(a []js.Value) (any, error) {
			ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
			defer cancel()
			conn, err := p.Dial(ctx, a[0].String(), net.JoinHostPort(a[1].String(), strconv.Itoa(a[2].Int())))
			if err != nil {
				return nil, err
			}
			return stream(conn), nil
		}),
		"status":  async(func(a []js.Value) (any, error) { return p.status(a[0].String()) }),
		"lookup":  async(func(a []js.Value) (any, error) { return p.lookup(a[0].String()), nil }),
		"resolve": async(func(a []js.Value) (any, error) { return resolve(p, a[0].String(), a[1].String()) }),
		"ping": async(func(a []js.Value) (any, error) {
			return ping(p, a[0].String(), time.Duration(a[1].Int())*time.Millisecond), nil
		}),
		"stop": async(func(_ []js.Value) (any, error) {
			ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
			defer cancel()
			return p.Stop(ctx) == nil, nil
		}),
	}, nil
}

func main() {
	js.Global().Set("pottyNetbirdJoin", async(join))
	select {}
}
