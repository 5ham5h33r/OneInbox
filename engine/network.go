package main

import (
	"context"
	"net"
	"sync/atomic"
	"time"

	"go.mau.fi/util/exhttp"
)

// Network looks names up through the DNS servers Android reports. A plain Go program can't
// find those by itself on Android, so the app passes them in and updates them.
type Network struct {
	dns  atomic.Pointer[[]string]
	next atomic.Uint32
}

func NewNetwork(dns []string) *Network {
	n := &Network{}
	n.SetDNS(dns)
	return n
}

func (n *Network) SetDNS(servers []string) {
	var ok []string
	for _, s := range servers {
		host := s
		if h, _, err := net.SplitHostPort(s); err == nil {
			host = h
		}
		if i := indexByte(host, '%'); i >= 0 {
			if net.ParseIP(host[:i]) == nil {
				continue
			}
		} else if net.ParseIP(host) == nil {
			continue
		}
		ok = append(ok, net.JoinHostPort(host, "53"))
	}
	n.dns.Store(&ok)
}

func indexByte(s string, b byte) int {
	for i := range len(s) {
		if s[i] == b {
			return i
		}
	}
	return -1
}

func (n *Network) dialer() *net.Dialer {
	d := &net.Dialer{Timeout: 15 * time.Second, KeepAlive: 30 * time.Second}
	d.Resolver = &net.Resolver{PreferGo: true, Dial: func(ctx context.Context, network, address string) (net.Conn, error) {
		plain := &net.Dialer{Timeout: 5 * time.Second}
		servers := *n.dns.Load()
		if len(servers) == 0 {
			return plain.DialContext(ctx, network, address) // not on Android: use the system's
		}
		// Each retry goes to the next server.
		return plain.DialContext(ctx, network, servers[int(n.next.Add(1)-1)%len(servers)])
	}}
	return d
}

func (n *Network) HTTP() exhttp.ClientSettings {
	return exhttp.SensibleClientSettings.WithDial(n.dialer().DialContext)
}
