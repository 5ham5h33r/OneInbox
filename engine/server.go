package main

import (
	"context"
	"crypto/subtle"
	"embed"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"mime"
	"net/http"
	"strings"
	"time"
)

//go:embed web
var webFiles embed.FS

const maxFile = 100 << 20

type Server struct {
	e     *Engine
	token string
	host  string // the only Host header we answer to
}

func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()
	static, _ := fs.Sub(webFiles, "web")
	mux.Handle("GET /", http.FileServerFS(static))

	api := func(pattern string, fn func(w http.ResponseWriter, r *http.Request) (any, error)) {
		mux.HandleFunc(pattern, func(w http.ResponseWriter, r *http.Request) {
			if !s.allowed(r) {
				writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "not allowed"})
				return
			}
			out, err := fn(w, r)
			switch {
			case errors.Is(err, errHandled):
			case errors.Is(err, errNotFound):
				writeJSON(w, http.StatusNotFound, map[string]string{"error": err.Error()})
			case errors.Is(err, errSignedOut):
				writeJSON(w, http.StatusConflict, map[string]string{"error": err.Error()})
			case err != nil:
				writeJSON(w, http.StatusBadGateway, map[string]string{"error": err.Error()})
			case out == nil:
				w.WriteHeader(http.StatusNoContent)
			default:
				writeJSON(w, http.StatusOK, out)
			}
		})
	}
	api("GET /api/state", func(http.ResponseWriter, *http.Request) (any, error) { return s.e.State(), nil })
	api("GET /api/chats", func(http.ResponseWriter, *http.Request) (any, error) { return s.e.Chats(), nil })
	api("GET /api/events", s.events)
	api("PUT /api/settings", func(w http.ResponseWriter, r *http.Request) (any, error) {
		in := s.e.State().Settings
		in.Muted, in.Categories, in.Looks = nil, nil, nil
		if err := readJSON(w, r, &in); err != nil {
			return nil, err
		}
		return nil, s.e.SetSettings(in)
	})
	api("POST /api/active", func(w http.ResponseWriter, r *http.Request) (any, error) {
		var in struct {
			ChatID string `json:"chatId"`
		}
		if err := readJSON(w, r, &in); err != nil {
			return nil, err
		}
		s.e.SetActive(in.ChatID)
		return nil, nil
	})
	api("POST /api/network", func(w http.ResponseWriter, r *http.Request) (any, error) {
		var in struct {
			DNS []string `json:"dns"`
		}
		if err := readJSON(w, r, &in); err != nil {
			return nil, err
		}
		s.e.net.SetDNS(in.DNS)
		return nil, nil
	})
	api("POST /api/wake", func(_ http.ResponseWriter, r *http.Request) (any, error) {
		if b, err := s.e.Backend(); err == nil {
			b.Wake(r.Context())
		}
		return nil, nil
	})
	api("POST /api/pair/mock", func(http.ResponseWriter, *http.Request) (any, error) { return nil, s.e.PairMock(time.Second) })
	api("POST /api/pair/google", func(w http.ResponseWriter, r *http.Request) (any, error) {
		var in struct {
			Cookies map[string]string `json:"cookies"`
		}
		if err := readJSON(w, r, &in); err != nil {
			return nil, err
		}
		return nil, s.e.PairGoogle(in.Cookies)
	})
	api("POST /api/pair/cancel", func(http.ResponseWriter, *http.Request) (any, error) { s.e.CancelPairing(); return nil, nil })
	api("POST /api/signout", func(_ http.ResponseWriter, r *http.Request) (any, error) {
		s.e.SignOut(context.WithoutCancel(r.Context()))
		return nil, nil
	})

	// Everything below needs an account.
	chat := func(pattern string, fn func(ctx context.Context, b Backend, w http.ResponseWriter, r *http.Request) (any, error)) {
		api(pattern, func(w http.ResponseWriter, r *http.Request) (any, error) {
			b, err := s.e.Backend()
			if err != nil {
				return nil, err
			}
			ctx, cancel := context.WithTimeout(r.Context(), 60*time.Second)
			defer cancel()
			return fn(ctx, b, w, r)
		})
	}
	chat("GET /api/chats/{id}/messages", func(ctx context.Context, b Backend, _ http.ResponseWriter, r *http.Request) (any, error) {
		return b.Messages(ctx, r.PathValue("id"), r.URL.Query().Get("cursor"))
	})
	chat("POST /api/chats/{id}/read", func(ctx context.Context, _ Backend, _ http.ResponseWriter, r *http.Request) (any, error) {
		return nil, s.e.MarkRead(ctx, r.PathValue("id"))
	})
	chat("POST /api/chats/{id}/send", s.send)
	chat("POST /api/chats/{id}/react", func(ctx context.Context, b Backend, w http.ResponseWriter, r *http.Request) (any, error) {
		var in struct {
			MessageID string `json:"messageId"`
			Emoji     string `json:"emoji"`
			Remove    bool   `json:"remove"`
		}
		if err := readJSON(w, r, &in); err != nil {
			return nil, err
		}
		return nil, b.React(ctx, r.PathValue("id"), in.MessageID, in.Emoji, in.Remove)
	})
	chat("GET /api/contacts", func(ctx context.Context, b Backend, _ http.ResponseWriter, _ *http.Request) (any, error) {
		return b.Contacts(ctx)
	})
	chat("POST /api/chats", func(ctx context.Context, b Backend, w http.ResponseWriter, r *http.Request) (any, error) {
		var in struct {
			Numbers []string `json:"numbers"`
			Name    string   `json:"name"`
		}
		if err := readJSON(w, r, &in); err != nil {
			return nil, err
		}
		if len(in.Numbers) == 0 {
			return nil, errors.New("add at least one number")
		}
		for i, n := range in.Numbers {
			clean, err := cleanNumber(n)
			if err != nil {
				return nil, err
			}
			in.Numbers[i] = clean
		}
		id, err := b.NewChat(ctx, in.Numbers, strings.TrimSpace(in.Name))
		return map[string]string{"id": id}, err
	})
	chat("GET /api/avatar", func(ctx context.Context, b Backend, w http.ResponseWriter, r *http.Request) (any, error) {
		pic, err := b.Avatar(ctx, r.URL.Query().Get("id"))
		if err != nil {
			return nil, err
		}
		w.Header().Set("Content-Type", http.DetectContentType(pic))
		_, _ = w.Write(pic)
		return nil, errHandled
	})
	chat("GET /api/media", func(ctx context.Context, b Backend, w http.ResponseWriter, r *http.Request) (any, error) {
		f, kind, err := b.OpenMedia(ctx, r.URL.Query().Get("id"))
		if err != nil {
			return nil, err
		}
		defer f.Close()
		if kind == "" {
			kind = "application/octet-stream"
		}
		w.Header().Set("Content-Type", kind)
		w.Header().Set("Content-Disposition", "attachment")
		_, _ = io.Copy(w, f)
		return nil, errHandled
	})
	api("POST /api/mock/{kind}", func(_ http.ResponseWriter, r *http.Request) (any, error) {
		b, err := s.e.Backend()
		if err != nil {
			return nil, err
		}
		m, ok := b.(*Mock)
		if !ok {
			return nil, errors.New("only for the mock account")
		}
		return nil, m.Simulate(r.PathValue("kind"))
	})
	return s.guard(mux)
}

var errHandled = errors.New("already answered")

func (s *Server) allowed(r *http.Request) bool {
	return subtle.ConstantTimeCompare([]byte(r.Header.Get("X-OneInbox-Token")), []byte(s.token)) == 1
}

func (s *Server) guard(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// Stops web pages from reaching the engine by pointing their own domain at 127.0.0.1.
		if r.Host != s.host {
			http.Error(w, "wrong host", http.StatusForbidden)
			return
		}
		h := w.Header()
		h.Set("Content-Security-Policy", "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' blob: data:; media-src blob:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'")
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("Referrer-Policy", "no-referrer")
		h.Set("Cache-Control", "no-store")
		next.ServeHTTP(w, r)
	})
}

func writeJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(v)
}

func readJSON(w http.ResponseWriter, r *http.Request, into any) error {
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(into); err != nil {
		return fmt.Errorf("couldn't read the request: %w", err)
	}
	return nil
}

func (s *Server) send(ctx context.Context, b Backend, w http.ResponseWriter, r *http.Request) (any, error) {
	r.Body = http.MaxBytesReader(w, r.Body, maxFile+1<<20)
	out := Outgoing{ChatID: r.PathValue("id")}
	parts, err := r.MultipartReader()
	if err != nil {
		return nil, err
	}
	for {
		p, err := parts.NextPart()
		if errors.Is(err, io.EOF) {
			break
		} else if err != nil {
			return nil, fmt.Errorf("couldn't read the message: %w", err)
		}
		data, err := io.ReadAll(p)
		if err != nil {
			return nil, errors.New("that file is too large")
		}
		switch p.FormName() {
		case "text":
			out.Text = string(data)
		case "replyTo":
			out.ReplyTo = string(data)
		case "tmpId":
			out.TmpID = string(data)
		case "sim":
			out.SIMID = string(data)
		case "file":
			kind, _, _ := mime.ParseMediaType(p.Header.Get("Content-Type"))
			out.File, out.Name, out.Mime = data, p.FileName(), kind
		}
	}
	if strings.TrimSpace(out.Text) == "" && len(out.File) == 0 {
		return nil, errors.New("the message is empty")
	}
	if out.TmpID == "" {
		return nil, errors.New("the message has no ID")
	}
	return nil, b.Send(ctx, out)
}

func (s *Server) events(w http.ResponseWriter, r *http.Request) (any, error) {
	ch, stop := s.e.Subscribe()
	defer stop()
	w.Header().Set("Content-Type", "application/x-ndjson")
	w.WriteHeader(http.StatusOK)
	rc, enc := http.NewResponseController(w), json.NewEncoder(w)
	tick := time.NewTicker(25 * time.Second)
	defer tick.Stop()
	for {
		var err error
		select {
		case <-r.Context().Done():
			return nil, errHandled
		case ev, ok := <-ch:
			if !ok {
				return nil, errHandled
			}
			err = enc.Encode(ev)
		case <-tick.C:
			err = enc.Encode(Event{Type: "tick"})
		}
		if err == nil {
			err = rc.Flush()
		}
		if err != nil {
			return nil, errHandled
		}
	}
}
