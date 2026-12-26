package main

import (
	"context"
	"errors"
	"slices"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/rs/zerolog"
)

// Settings the user can change.
type Settings struct {
	HidePromos bool            `json:"hidePromos"` // keep -P chats out of All
	MutePromos bool            `json:"mutePromos"` // no alerts for -P chats
	Muted      map[string]bool `json:"muted"`      // chat ID -> muted
	Theme      string          `json:"theme"`      // system, light, dark
	Categories []OwnCategory   `json:"categories"` // tabs the user made
	Looks      map[string]Look `json:"looks"`      // chat ID -> colour and background
	TextSize   int             `json:"textSize"`   // percent
	SwipeRight string          `json:"swipeRight"` // read, mute, call or none
	SwipeLeft  string          `json:"swipeLeft"`
}

// OwnCategory is a tab the user made and filled by hand.
type OwnCategory struct {
	ID    string   `json:"id"`
	Name  string   `json:"name"`
	Chats []string `json:"chats"`
}

// Look is how one chat is decorated. Empty means the usual look.
type Look struct {
	Color string `json:"color"`
	Back  string `json:"back"`
}

var (
	swipes = []string{"read", "mute", "call", "none"}
	colors = []string{"", "teal", "rust", "blue", "plum", "rose", "olive", "slate"}
	backs  = []string{"", "dots", "waves", "grid", "dusk", "mist"}
)

// tidy fixes anything missing or out of range, so an old or odd settings file still works.
func (s *Settings) tidy() {
	if s.Theme != "light" && s.Theme != "dark" {
		s.Theme = "system"
	}
	muted := map[string]bool{}
	for id, on := range s.Muted {
		if on {
			muted[id] = true
		}
	}
	s.Muted = muted
	looks := map[string]Look{}
	for id, l := range s.Looks {
		if l != (Look{}) && slices.Contains(colors, l.Color) && slices.Contains(backs, l.Back) {
			looks[id] = l
		}
	}
	s.Looks = looks
	cats, seen := []OwnCategory{}, map[string]bool{}
	for _, c := range s.Categories {
		name := []rune(strings.TrimSpace(c.Name))
		if c.ID == "" || len(name) == 0 || seen[c.ID] || len(cats) == 20 {
			continue
		}
		seen[c.ID] = true
		c.Name = string(name[:min(len(name), 24)])
		chats := []string{}
		for _, id := range c.Chats {
			if !slices.Contains(chats, id) {
				chats = append(chats, id)
			}
		}
		c.Chats = chats
		cats = append(cats, c)
	}
	s.Categories = cats
	if s.TextSize == 0 {
		s.TextSize = 100
	}
	s.TextSize = max(80, min(s.TextSize, 160))
	if !slices.Contains(swipes, s.SwipeRight) {
		s.SwipeRight = "read"
	}
	if !slices.Contains(swipes, s.SwipeLeft) {
		s.SwipeLeft = "mute"
	}
}

func defaultSettings() Settings {
	s := Settings{HidePromos: true, MutePromos: true}
	s.tidy()
	return s
}

// Alert is what the Android side turns into a notification.
type Alert struct {
	ChatID   string `json:"chatId"`
	Title    string `json:"title"`
	Sender   string `json:"sender"`
	Text     string `json:"text"`
	Time     int64  `json:"time"`
	Group    bool   `json:"group"`
	CanReply bool   `json:"canReply"`
	SIM      string `json:"sim"`
}

type Event struct {
	Type string `json:"type"` // state chats message alert read
	Data any    `json:"data"`
}

type Pairing struct {
	Emoji string `json:"emoji"`
	Error string `json:"error"`
}

type State struct {
	Mode     string   `json:"mode"` // "", "mock", "google"
	Account  string   `json:"account"`
	Status   Status   `json:"status"`
	SIMs     []SIM    `json:"sims"`
	Settings Settings `json:"settings"`
	Pairing  Pairing  `json:"pairing"`
}

type saved struct {
	Mode     string `json:"mode"`
	LastSeen int64  `json:"lastSeen"` // newest message time already handled, unix ms
}

// Engine holds the inbox and passes changes on to the screens and to notifications.
type Engine struct {
	mu       sync.Mutex
	log      zerolog.Logger
	vault    *Vault
	backend  Backend
	cancel   context.CancelFunc
	gen      int // goes up on every sign-in or sign-out, so late events from an old account are dropped
	state    State
	saved    saved
	chats    map[string]*Chat
	alerted  map[string]bool
	alertLog []string
	active   string // chat open on screen
	subs     map[chan Event]bool
	net      *Network

	pairCancel context.CancelFunc
}

func NewEngine(v *Vault, n *Network, log zerolog.Logger) *Engine {
	e := &Engine{log: log, vault: v, net: n, chats: map[string]*Chat{}, alerted: map[string]bool{}, subs: map[chan Event]bool{}}
	e.state.Settings = defaultSettings()
	e.state.Status.Code = "signed_out"
	e.state.SIMs = []SIM{}
	if _, err := v.Load("settings", &e.state.Settings); err != nil {
		log.Warn().Err(err).Msg("Using default settings")
		e.state.Settings = defaultSettings()
	}
	e.state.Settings.tidy()
	if _, err := v.Load("account", &e.saved); err != nil {
		log.Warn().Err(err).Msg("No saved account")
	}
	return e
}

// Resume reconnects whatever account was signed in last time.
func (e *Engine) Resume() {
	switch e.saved.Mode {
	case "mock":
		e.use("mock", func(s Sink) Backend { return NewMock(s) }, false)
	case "google":
		b, err := LoadGoogle(e.vault, e.net, e.log)
		if err != nil {
			e.log.Error().Err(err).Msg("Saved session can't be used")
			e.mu.Lock()
			e.state.Status = Status{"expired", "Your saved sign-in can't be opened. Please sign in again."}
			e.mu.Unlock()
			return
		}
		e.use("google", b, false)
	}
}

// use switches to a new backend and starts it.
func (e *Engine) use(mode string, build func(Sink) Backend, fresh bool) {
	e.mu.Lock()
	old, oldCancel := e.backend, e.cancel
	e.gen++
	sink := &sink{e: e, gen: e.gen}
	ctx, cancel := context.WithCancel(context.Background())
	b := build(sink)
	e.backend, e.cancel = b, cancel
	e.chats = map[string]*Chat{}
	e.state.Mode, e.state.Account = mode, b.Account()
	e.state.Status = Status{Code: "connecting"}
	e.state.Pairing = Pairing{}
	e.state.SIMs = []SIM{}
	e.saved.Mode = mode
	if fresh {
		e.saved.LastSeen = 0
	}
	e.saveAccountLocked()
	e.emitLocked("state", e.state)
	e.emitLocked("chats", []*Chat{})
	e.mu.Unlock()
	if oldCancel != nil {
		oldCancel()
	}
	if old != nil {
		old.Stop()
	}
	b.Start(ctx)
}

func (e *Engine) saveAccountLocked() {
	if err := e.vault.Save("account", e.saved); err != nil {
		e.log.Error().Err(err).Msg("Couldn't save the account state")
	}
}

// SignOut unpairs and removes everything saved for the account.
func (e *Engine) SignOut(ctx context.Context) {
	e.mu.Lock()
	b, cancel := e.backend, e.cancel
	e.dropLocked(Status{Code: "signed_out"})
	e.mu.Unlock()
	if b != nil {
		if err := b.Unpair(ctx); err != nil {
			e.log.Warn().Err(err).Msg("Couldn't tell the phone about the sign-out")
		}
		cancel()
		b.Stop()
	}
}

func (e *Engine) dropLocked(st Status) {
	e.gen++
	e.backend, e.cancel = nil, nil
	e.chats = map[string]*Chat{}
	e.state.Mode, e.state.Account = "", ""
	e.state.SIMs = []SIM{}
	e.state.Status = st
	e.state.Pairing = Pairing{}
	e.saved = saved{}
	e.saveAccountLocked()
	if err := e.vault.Delete("session"); err != nil {
		e.log.Error().Err(err).Msg("Couldn't delete the session")
	}
	e.emitLocked("state", e.state)
	e.emitLocked("chats", []*Chat{})
}

var errSignedOut = errors.New("you're signed out")

func (e *Engine) Backend() (Backend, error) {
	e.mu.Lock()
	defer e.mu.Unlock()
	if e.backend == nil {
		return nil, errSignedOut
	}
	return e.backend, nil
}

func (e *Engine) State() State {
	e.mu.Lock()
	defer e.mu.Unlock()
	return e.copyStateLocked()
}

func (e *Engine) copyStateLocked() State {
	s := e.state
	s.SIMs = append([]SIM{}, e.state.SIMs...)
	s.Settings.tidy() // also copies the maps and lists
	return s
}

func (e *Engine) Chats() []*Chat {
	e.mu.Lock()
	defer e.mu.Unlock()
	return e.listLocked()
}

func (e *Engine) listLocked() []*Chat {
	out := make([]*Chat, 0, len(e.chats))
	for _, c := range e.chats {
		cp := *c
		cp.Muted = e.state.Settings.Muted[c.ID]
		out = append(out, &cp)
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Pinned != out[j].Pinned {
			return out[i].Pinned
		}
		if out[i].Time != out[j].Time {
			return out[i].Time > out[j].Time
		}
		return out[i].ID < out[j].ID
	})
	return out
}

func (e *Engine) SetSettings(s Settings) error {
	s.tidy()
	e.mu.Lock()
	defer e.mu.Unlock()
	if err := e.vault.Save("settings", s); err != nil {
		return err
	}
	e.state.Settings = s
	e.emitLocked("state", e.copyStateLocked())
	e.emitLocked("chats", e.listLocked())
	return nil
}

// SetActive records which chat is on screen, so it doesn't alert.
func (e *Engine) SetActive(chatID string) {
	e.mu.Lock()
	e.active = chatID
	e.mu.Unlock()
}

// MarkRead clears the unread mark straight away and tells the phone.
func (e *Engine) MarkRead(ctx context.Context, chatID string) error {
	e.mu.Lock()
	c, b := e.chats[chatID], e.backend
	if c == nil || b == nil {
		e.mu.Unlock()
		return errNotFound
	}
	wasUnread, last := c.Unread, c.LastMessageID
	c.Unread = false
	if wasUnread {
		e.emitLocked("chats", e.listLocked())
	}
	e.emitLocked("read", chatID)
	e.mu.Unlock()
	if !wasUnread || last == "" {
		return nil
	}
	return b.MarkRead(ctx, chatID, last)
}

func (e *Engine) Subscribe() (chan Event, func()) {
	ch := make(chan Event, 256)
	e.mu.Lock()
	e.subs[ch] = true
	ch <- Event{"state", e.copyStateLocked()}
	ch <- Event{"chats", e.listLocked()}
	e.mu.Unlock()
	return ch, func() {
		e.mu.Lock()
		if e.subs[ch] {
			delete(e.subs, ch)
			close(ch)
		}
		e.mu.Unlock()
	}
}

func (e *Engine) emitLocked(kind string, data any) {
	if st, ok := data.(State); ok && kind == "state" {
		_ = st
		data = e.copyStateLocked()
	}
	for ch := range e.subs {
		select {
		case ch <- Event{kind, data}:
		default:
			// A stuck reader is dropped; it reconnects and gets a fresh copy.
			delete(e.subs, ch)
			close(ch)
		}
	}
}

func (e *Engine) alertLocked(key string, c *Chat, sender, text string, at int64) {
	if e.alerted[key] {
		return
	}
	e.alerted[key] = true
	e.alertLog = append(e.alertLog, key)
	if len(e.alertLog) > 2000 {
		delete(e.alerted, e.alertLog[0])
		e.alertLog = e.alertLog[1:]
	}
	if !e.shouldAlertLocked(c) {
		return
	}
	sim := ""
	if len(e.state.SIMs) > 1 {
		for _, s := range e.state.SIMs {
			if s.ID == c.SIMID {
				sim = s.Carrier
			}
		}
	}
	e.emitLocked("alert", Alert{ChatID: c.ID, Title: c.Name, Sender: sender, Text: text, Time: at, Group: c.Group,
		CanReply: !c.ReadOnly && c.Category == Personal, SIM: sim})
}

func (e *Engine) shouldAlertLocked(c *Chat) bool {
	switch {
	case e.active == c.ID:
		return false
	case e.state.Settings.Muted[c.ID]:
		return false
	case c.Category == Promotional && e.state.Settings.MutePromos:
		return false
	}
	return true
}

// sink is a backend's way in. It goes quiet once its account is no longer the current one.
type sink struct {
	e   *Engine
	gen int
}

func (s *sink) lock() bool {
	s.e.mu.Lock()
	if s.gen != s.e.gen {
		s.e.mu.Unlock()
		return false
	}
	return true
}

func (s *sink) SetStatus(code, note string) {
	if !s.lock() {
		return
	}
	defer s.e.mu.Unlock()
	st := Status{code, note}
	if s.e.state.Status != st {
		s.e.state.Status = st
		s.e.emitLocked("state", s.e.state)
	}
}

func (s *sink) SetSIMs(sims []SIM) {
	if !s.lock() {
		return
	}
	defer s.e.mu.Unlock()
	sort.Slice(sims, func(i, j int) bool { return sims[i].Slot < sims[j].Slot })
	s.e.state.SIMs = sims
	s.e.emitLocked("state", s.e.state)
}

// SetChats adds or replaces chats. full means this is the whole inbox, so it is also where
// messages that arrived while we were disconnected are noticed.
func (s *sink) SetChats(chats []*Chat, full bool) {
	if !s.lock() {
		return
	}
	e := s.e
	defer e.mu.Unlock()
	firstEver := e.saved.LastSeen == 0
	seen := e.saved.LastSeen
	for _, c := range chats {
		if old := e.chats[c.ID]; old != nil && c.SIMID == "" {
			c.SIMID = old.SIMID
		}
		cp := *c
		e.chats[c.ID] = &cp
		if full {
			if !firstEver && c.Unread && !c.PreviewFromMe && c.Time > seen {
				e.alertLocked(c.LastMessageID, c, "", c.Preview, c.Time)
			}
			if c.Time > e.saved.LastSeen {
				e.saved.LastSeen = c.Time
			}
		}
	}
	if full {
		if e.saved.LastSeen == 0 {
			e.saved.LastSeen = time.Now().UnixMilli()
		}
		e.saveAccountLocked()
	}
	e.emitLocked("chats", e.listLocked())
}

func (s *sink) GotMessage(m *Message, live bool) {
	if !s.lock() {
		return
	}
	e := s.e
	defer e.mu.Unlock()
	e.emitLocked("message", m)
	if !live || m.FromMe || m.System || m.Deleted || m.Status != "received" {
		return
	}
	c := e.chats[m.ChatID]
	if c == nil {
		return // the backend sends the chat before its first message
	}
	if m.Time > e.saved.LastSeen {
		e.saved.LastSeen = m.Time
		e.saveAccountLocked()
	}
	text := m.Text
	if text == "" && len(m.Media) > 0 {
		text = mediaLabel(m.Media[0].Mime)
	}
	sender := ""
	if c.Group {
		sender = m.Sender
	}
	e.alertLocked(m.ID, c, sender, text, m.Time)
}

func (s *sink) SessionChanged() {
	if !s.lock() {
		return
	}
	b := s.e.backend
	s.e.mu.Unlock()
	if g, ok := b.(*Google); ok {
		if err := s.e.vault.Save("session", g.Auth()); err != nil {
			s.e.log.Error().Err(err).Msg("Couldn't save the session")
		}
	}
}

func (s *sink) SessionEnded(note string) {
	if !s.lock() {
		return
	}
	b, cancel := s.e.backend, s.e.cancel
	s.e.dropLocked(Status{"expired", note})
	s.e.mu.Unlock()
	go func() {
		if cancel != nil {
			cancel()
		}
		if b != nil {
			b.Stop()
		}
	}()
}

func mediaLabel(mime string) string {
	switch {
	case len(mime) >= 5 && mime[:5] == "image":
		return "Photo"
	case len(mime) >= 5 && mime[:5] == "video":
		return "Video"
	case len(mime) >= 5 && mime[:5] == "audio":
		return "Voice message"
	}
	return "File"
}
