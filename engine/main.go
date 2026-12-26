// OneInbox engine: keeps the inbox and serves the app's screens on this device only.
package main

import (
	"bufio"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"strings"
	"time"

	"github.com/rs/zerolog"
)

// Config arrives as one line on standard input, so the key and token never show up in the
// process list or in a file.
type Config struct {
	Dir   string   `json:"dir"`
	Key   string   `json:"key"`   // base64, 32 bytes, held by the Android Keystore
	Token string   `json:"token"` // new on every start
	DNS   []string `json:"dns"`
	Port  int      `json:"port"` // 0 picks a free one
}

func run() error {
	in := bufio.NewReader(os.Stdin)
	line, err := in.ReadBytes('\n')
	if err != nil {
		return fmt.Errorf("no settings on standard input: %w", err)
	}
	var cfg Config
	if err = json.Unmarshal(line, &cfg); err != nil {
		return fmt.Errorf("couldn't read the settings: %w", err)
	}
	key, err := base64.StdEncoding.DecodeString(cfg.Key)
	if err != nil {
		return fmt.Errorf("bad key: %w", err)
	}
	if len(cfg.Token) < 32 {
		return fmt.Errorf("the token is too short")
	}
	vault, err := NewVault(cfg.Dir, key)
	if err != nil {
		return err
	}
	// Info level only: libgm's debug and trace logs can include message details.
	log := zerolog.New(zerolog.ConsoleWriter{Out: os.Stderr, NoColor: true, TimeFormat: time.TimeOnly}).Level(zerolog.InfoLevel).With().Timestamp().Logger()
	zerolog.DefaultContextLogger = &log
	e := NewEngine(vault, NewNetwork(cfg.DNS), log)
	ln, err := net.Listen("tcp", fmt.Sprintf("127.0.0.1:%d", cfg.Port))
	if err != nil {
		return err
	}
	host := ln.Addr().String()
	srv := &http.Server{Handler: (&Server{e: e, token: cfg.Token, host: host}).Handler(), ReadHeaderTimeout: 10 * time.Second}
	go func() {
		// Standard input closes when the app goes away; stop with it.
		_, _ = io.Copy(io.Discard, in)
		os.Exit(0)
	}()
	fmt.Printf("READY %s\n", host[strings.LastIndexByte(host, ':')+1:])
	e.Resume()
	return srv.Serve(ln)
}

func main() {
	if err := run(); err != nil {
		fmt.Fprintln(os.Stderr, "engine:", err)
		os.Exit(1)
	}
}
