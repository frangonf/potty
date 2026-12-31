//go:build linux

// A test-only SSH channel over an anonymous Unix socket pair. No network
// listener, disk identity, shell command, or SSH agent on either end.
package main

import (
	"bytes"
	"crypto/ed25519"
	"crypto/rand"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"os/exec"
	"os/signal"
	"syscall"

	"github.com/creack/pty"
	"golang.org/x/crypto/ssh"
	"golang.org/x/term"
)

func check(err error) {
	if err != nil {
		panic(err)
	}
}

func identity() ssh.Signer {
	_, private, err := ed25519.GenerateKey(rand.Reader)
	check(err)
	signer, err := ssh.NewSignerFromKey(private)
	check(err)
	return signer
}

func connect(fd int) net.Conn {
	f := os.NewFile(uintptr(fd), "local")
	defer f.Close()
	c, err := net.FileConn(f)
	check(err)
	return c
}

type Size struct{ Cols, Rows, X, Y uint32 }
type PTY struct {
	Term             string
	Cols, Rows, X, Y uint32
	Modes            string
}

func size() Size {
	s, err := pty.GetsizeFull(os.Stdin)
	check(err)
	return Size{uint32(s.Cols), uint32(s.Rows), uint32(s.X), uint32(s.Y)}
}

func serve(conn net.Conn, key ssh.Signer, fixture ssh.PublicKey) {
	config := &ssh.ServerConfig{PublicKeyCallback: func(_ ssh.ConnMetadata, presented ssh.PublicKey) (*ssh.Permissions, error) {
		if !bytes.Equal(presented.Marshal(), fixture.Marshal()) {
			return nil, errors.New("unknown fixture key")
		}
		return nil, nil
	}}
	config.AddHostKey(key)
	server, channels, reqs, err := ssh.NewServerConn(conn, config)
	check(err)
	defer server.Close()
	go ssh.DiscardRequests(reqs)
	request := <-channels
	if request == nil || request.ChannelType() != "session" {
		panic("no session")
	}
	channel, events, err := request.Accept()
	check(err)
	defer channel.Close()
	var setup PTY
	first := <-events
	if first == nil || first.Type != "pty-req" {
		panic("expected pty")
	}
	check(ssh.Unmarshal(first.Payload, &setup))
	check(first.Reply(true, nil))
	next := <-events
	if next == nil || next.Type != "shell" {
		panic("expected shell")
	}
	// Fixed test application agreed in advance, never supplied on the channel.
	cmd := exec.Command(os.Args[1], os.Args[2:]...)
	cmd.Env = append(os.Environ(),
		"SSH_CLIENT=127.0.0.1 10001 22",
		"SSH_CONNECTION=127.0.0.1 10001 127.0.0.1 22",
	)
	pt, err := pty.StartWithSize(cmd, &pty.Winsize{Rows: uint16(setup.Rows), Cols: uint16(setup.Cols), X: uint16(setup.X), Y: uint16(setup.Y)})
	check(err)
	defer pt.Close()
	check(next.Reply(true, nil))
	go func() {
		for msg := range events {
			var s Size
			if msg.Type != "window-change" || ssh.Unmarshal(msg.Payload, &s) != nil {
				msg.Reply(false, nil)
				continue
			}
			err := pty.Setsize(pt, &pty.Winsize{Rows: uint16(s.Rows), Cols: uint16(s.Cols), X: uint16(s.X), Y: uint16(s.Y)})
			msg.Reply(err == nil, nil)
		}
	}()
	go io.Copy(pt, channel)
	_, err = io.Copy(channel, pt)
	if err != nil && !errors.Is(err, syscall.EIO) {
		panic(err)
	}
	if err = cmd.Wait(); err != nil && cmd.ProcessState == nil {
		panic(err)
	}
	code := cmd.ProcessState.ExitCode()
	if code < 0 {
		code = 127
	}
	_, err = channel.SendRequest("exit-status", false, ssh.Marshal(struct{ Code uint32 }{uint32(code)}))
	check(err)
}

func exercise() int {
	if len(os.Args) < 2 || (os.Args[1] != "/opt/bin/tg" && os.Args[1] != "/opt/node") {
		panic("run inside the isolated graphics harness")
	}
	orig, err := term.MakeRaw(0)
	check(err)
	defer term.Restore(0, orig)
	host, user := identity(), identity()
	fds, err := syscall.Socketpair(syscall.AF_UNIX, syscall.SOCK_STREAM|syscall.SOCK_CLOEXEC, 0)
	check(err)
	go serve(connect(fds[0]), host, user.PublicKey())
	conn, channels, reqs, err := ssh.NewClientConn(connect(fds[1]), "fixture:22", &ssh.ClientConfig{
		User:            "fixture",
		Auth:            []ssh.AuthMethod{ssh.PublicKeys(user)},
		HostKeyCallback: ssh.FixedHostKey(host.PublicKey()),
	})
	check(err)
	client := ssh.NewClient(conn, channels, reqs)
	defer client.Close()
	session, err := client.NewSession()
	check(err)
	defer session.Close()
	session.Stdin = os.Stdin
	session.Stdout = os.Stdout
	session.Stderr = os.Stderr
	resizes := make(chan os.Signal, 1)
	signal.Notify(resizes, syscall.SIGWINCH)
	defer signal.Stop(resizes)
	s := size()
	ok, err := session.SendRequest("pty-req", true, ssh.Marshal(PTY{os.Getenv("TERM"), s.Cols, s.Rows, s.X, s.Y, "\x00"}))
	check(err)
	if !ok {
		panic("PTY rejected")
	}
	check(session.Shell())
	go func() {
		for range resizes {
			_, err := session.SendRequest("window-change", false, ssh.Marshal(size()))
			if err != nil {
				return
			}
		}
	}()
	err = session.Wait()
	if err == nil {
		return 0
	}
	var exit *ssh.ExitError
	if errors.As(err, &exit) {
		return exit.ExitStatus()
	}
	fmt.Fprintln(os.Stderr, err)
	return 126
}

func main() { os.Exit(exercise()) }
