package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime/multipart"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/rs/zerolog"

	"go.mau.fi/mautrix-gmessages/pkg/libgm"
	"go.mau.fi/mautrix-gmessages/pkg/libgm/events"
	"go.mau.fi/mautrix-gmessages/pkg/libgm/gmproto"
)

func TestClassify(t *testing.T) {
	for in, want := range map[string]Category{
		"VM-FRSHCT-P": Promotional, "ax-hdfc-s": Service, "JD-NVBANK-T": Transactional, "VK-CIVICS-G": Government,
		"AD-612345-P": Promotional, "AX\u2011NVBANK\u2011T": Transactional, " VM-FRSHCT-P ": Promotional,
		"VM-FRSHCT": Business, "NVBANK": Business, "72975": Business, "VM-FRSHCT-X": Business,
		"+919845000121": Personal, "+1 (213) 555-0142": Personal, "9845000121": Personal, "": Personal, "maya@example.com": Personal,
	} {
		if got := Classify(in); got != want {
			t.Errorf("Classify(%q) = %s, want %s", in, got, want)
		}
	}
	if got := ClassifyChat(false, []string{"+12135550142"}, []string{"J-P"}); got != Personal {
		t.Errorf("a contact whose name ends in -P became %s", got)
	}
	if got := ClassifyChat(true, []string{"VM-FRSHCT-P"}, nil); got != Personal {
		t.Errorf("a group became %s", got)
	}
	if got := ClassifyChat(false, []string{"+919845000121"}, []string{"VM-FRSHCT-P"}); got != Promotional {
		t.Errorf("a header that only shows in the name became %s", got)
	}
}

func testVault(t *testing.T) (*Vault, string) {
	dir := t.TempDir()
	v, err := NewVault(dir, bytes.Repeat([]byte{7}, 32))
	if err != nil {
		t.Fatal(err)
	}
	return v, dir
}

func TestVault(t *testing.T) {
	v, dir := testVault(t)
	if err := v.Save("session", map[string]string{"SID": "super-secret"}); err != nil {
		t.Fatal(err)
	}
	raw, _ := os.ReadFile(filepath.Join(dir, "session.enc"))
	if bytes.Contains(raw, []byte("super-secret")) {
		t.Fatal("saved in the clear")
	}
	var got map[string]string
	if ok, err := v.Load("session", &got); !ok || err != nil || got["SID"] != "super-secret" {
		t.Fatal(ok, err, got)
	}
	other, _ := NewVault(dir, bytes.Repeat([]byte{8}, 32))
	if ok, err := other.Load("session", &got); ok || err == nil {
		t.Fatal("opened with the wrong key")
	}
	if err := os.Rename(filepath.Join(dir, "session.enc"), filepath.Join(dir, "account.enc")); err != nil {
		t.Fatal(err)
	}
	if ok, err := v.Load("account", &got); ok || err == nil {
		t.Fatal("a file swapped under another name was accepted")
	}
	if left, _ := filepath.Glob(filepath.Join(dir, "*.tmp")); len(left) > 0 {
		t.Fatal("temporary files left behind", left)
	}
}

func testEngine(t *testing.T) *Engine {
	v, _ := testVault(t)
	return NewEngine(v, NewNetwork(nil), zerolog.Nop())
}

func useMock(t *testing.T, e *Engine) *Mock {
	var m *Mock
	e.use("mock", func(s Sink) Backend { m = NewMock(s); m.speed = 5 * time.Millisecond; return m }, true)
	t.Cleanup(func() { e.SignOut(context.Background()) })
	return m
}

// alerts returns the chat IDs that alerted while fn ran.
func alerts(t *testing.T, e *Engine, fn func()) []string {
	t.Helper()
	ch, stop := e.Subscribe()
	defer stop()
	fn()
	time.Sleep(30 * time.Millisecond)
	var out []string
	for {
		select {
		case ev := <-ch:
			if a, ok := ev.Data.(Alert); ok {
				out = append(out, a.ChatID)
			}
		default:
			return out
		}
	}
}

func TestAlertRules(t *testing.T) {
	e := testEngine(t)
	m := useMock(t, e)
	check := func(what string, got []string, want ...string) {
		t.Helper()
		if strings.Join(got, ",") != strings.Join(want, ",") {
			t.Errorf("%s: alerted for %v, want %v", what, got, want)
		}
	}
	all := func() {
		for _, k := range []string{"promo", "otp", "personal", "group"} {
			if err := m.Simulate(k); err != nil {
				t.Fatal(err)
			}
		}
	}
	check("defaults mute only -P", alerts(t, e, all), "bank", "leo", "hike")
	s := e.State().Settings
	s.MutePromos = false
	s.Muted = map[string]bool{"hike": true}
	if err := e.SetSettings(s); err != nil {
		t.Fatal(err)
	}
	check("promos on, group muted", alerts(t, e, all), "shop", "bank", "leo")
	e.SetActive("leo")
	check("open chat stays quiet", alerts(t, e, all), "shop", "bank")
}

func TestMissedMessagesAlertOnce(t *testing.T) {
	e := testEngine(t)
	var s Sink
	e.use("mock", func(x Sink) Backend { s = x; return NewMock(x) }, true)
	now := time.Now().UnixMilli()
	chat := func(id string, at int64, unread, mine bool) *Chat {
		return &Chat{ID: id, Name: id, Category: Personal, Time: at, Unread: unread, PreviewFromMe: mine, LastMessageID: id + "-1", Preview: "x"}
	}
	got := alerts(t, e, func() {
		s.SetChats([]*Chat{chat("new", now+1000, true, false), chat("old", now-9e8, true, false), chat("mine", now+1000, true, true), chat("read", now+1000, false, false)}, true)
		s.SetChats([]*Chat{chat("new", now+1000, true, false)}, true)
		s.GotMessage(&Message{ID: "new-1", ChatID: "new", Status: "received", Time: now + 1000}, true)
	})
	if strings.Join(got, ",") != "new" {
		t.Errorf("alerted for %v, want only new, once", got)
	}
}

func TestOldAccountCantWriteToNewOne(t *testing.T) {
	e := testEngine(t)
	var first Sink
	e.use("mock", func(x Sink) Backend { first = x; return NewMock(x) }, true)
	e.SignOut(context.Background())
	first.SetChats([]*Chat{{ID: "ghost"}}, true)
	first.SetStatus("connected", "")
	if len(e.Chats()) != 0 || e.State().Status.Code != "signed_out" {
		t.Fatal("a signed-out account still changed the inbox")
	}
}

func TestResume(t *testing.T) {
	v, dir := testVault(t)
	e := NewEngine(v, NewNetwork(nil), zerolog.Nop())
	useMock(t, e)
	again := NewEngine(v, NewNetwork(nil), zerolog.Nop())
	again.Resume()
	if again.State().Mode != "mock" || len(again.Chats()) == 0 {
		t.Fatal("the account didn't come back after a restart")
	}
	again.SignOut(context.Background())
	if _, err := os.Stat(filepath.Join(dir, "session.enc")); err == nil {
		t.Fatal("the session survived signing out")
	}
}

type client struct {
	t     *testing.T
	url   string
	token string
}

func (c client) do(method, path string, body io.Reader, kind string) (int, []byte) {
	c.t.Helper()
	r, _ := http.NewRequest(method, c.url+path, body)
	r.Header.Set("X-OneInbox-Token", c.token)
	if kind != "" {
		r.Header.Set("Content-Type", kind)
	}
	resp, err := http.DefaultClient.Do(r)
	if err != nil {
		c.t.Fatal(err)
	}
	defer resp.Body.Close()
	b, _ := io.ReadAll(resp.Body)
	return resp.StatusCode, b
}

func testServer(t *testing.T) (*Engine, *Mock, client) {
	e := testEngine(t)
	m := useMock(t, e)
	s := &Server{e: e, token: strings.Repeat("k", 32)}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { s.Handler().ServeHTTP(w, r) }))
	s.host = strings.TrimPrefix(srv.URL, "http://")
	t.Cleanup(srv.Close)
	return e, m, client{t, srv.URL, s.token}
}

func TestServerIsLocked(t *testing.T) {
	_, _, c := testServer(t)
	bad := c
	bad.token = "nope"
	for _, p := range []string{"/api/state", "/api/chats", "/api/events", "/api/chats/leo/messages", "/api/media?id=trail", "/api/contacts"} {
		if code, _ := bad.do("GET", p, nil, ""); code != http.StatusUnauthorized {
			t.Errorf("%s answered %d without the token", p, code)
		}
	}
	r, _ := http.NewRequest("GET", c.url+"/api/state", nil)
	r.Header.Set("X-OneInbox-Token", c.token)
	r.Host = "evil.example"
	resp, err := http.DefaultClient.Do(r)
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusForbidden {
		t.Errorf("a different host name got %d", resp.StatusCode)
	}
	if code, body := c.do("GET", "/api/state", nil, ""); code != 200 || !bytes.Contains(body, []byte(`"mock"`)) {
		t.Errorf("the right token got %d %s", code, body)
	}
}

func sendForm(fields map[string]string, file []byte) (io.Reader, string) {
	var b bytes.Buffer
	w := multipart.NewWriter(&b)
	for k, v := range fields {
		_ = w.WriteField(k, v)
	}
	if file != nil {
		p, _ := w.CreateFormFile("file", "note.txt")
		_, _ = p.Write(file)
	}
	w.Close()
	return &b, w.FormDataContentType()
}

func TestSendReadReactPage(t *testing.T) {
	e, _, c := testServer(t)
	body, kind := sendForm(map[string]string{"text": "hello", "tmpId": "t1"}, nil)
	if code, b := c.do("POST", "/api/chats/leo/send", body, kind); code != 204 {
		t.Fatal(code, string(b))
	}
	body, kind = sendForm(map[string]string{"tmpId": "t2"}, []byte("file body"))
	if code, b := c.do("POST", "/api/chats/leo/send", body, kind); code != 204 {
		t.Fatal(code, string(b))
	}
	body, kind = sendForm(map[string]string{"text": "  ", "tmpId": "t3"}, nil)
	if code, _ := c.do("POST", "/api/chats/leo/send", body, kind); code == 204 {
		t.Fatal("an empty message was sent")
	}
	time.Sleep(120 * time.Millisecond)
	var page Page
	_, b := c.do("GET", "/api/chats/leo/messages", nil, "")
	if err := json.Unmarshal(b, &page); err != nil {
		t.Fatal(err)
	}
	var hello, file *Message
	for _, m := range page.Messages {
		switch m.TmpID {
		case "t1":
			hello = m
		case "t2":
			file = m
		}
	}
	if hello == nil || hello.Status != "read" || file == nil || len(file.Media) != 1 {
		t.Fatalf("sent messages came back wrong: %+v %+v", hello, file)
	}
	if _, got := c.do("GET", "/api/media?id="+file.Media[0].ID, nil, ""); string(got) != "file body" {
		t.Errorf("the file came back as %q", got)
	}
	in, _ := json.Marshal(map[string]any{"messageId": hello.ID, "emoji": "👍"})
	if code, _ := c.do("POST", "/api/chats/leo/react", bytes.NewReader(in), ""); code != 204 {
		t.Error("couldn't react")
	}
	if code, _ := c.do("POST", "/api/chats/leo/read", nil, ""); code != 204 {
		t.Error("couldn't mark as read")
	}
	for _, ch := range e.Chats() {
		if ch.ID == "leo" && ch.Unread {
			t.Error("still unread")
		}
	}
	seen, cursor := map[string]bool{}, ""
	for range 10 {
		var p Page
		_, b = c.do("GET", "/api/chats/band/messages?cursor="+cursor, nil, "")
		_ = json.Unmarshal(b, &p)
		for _, m := range p.Messages {
			if seen[m.ID] {
				t.Fatal("a message appeared on two pages")
			}
			seen[m.ID] = true
		}
		if cursor = p.Cursor; cursor == "" {
			break
		}
	}
	if len(seen) != 90 {
		t.Errorf("paged through %d messages, want 90", len(seen))
	}
}

func TestEventsStream(t *testing.T) {
	_, m, c := testServer(t)
	r, _ := http.NewRequest("GET", c.url+"/api/events", nil)
	r.Header.Set("X-OneInbox-Token", c.token)
	resp, err := http.DefaultClient.Do(r)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	sc := bufio.NewScanner(resp.Body)
	sc.Buffer(nil, 1<<20)
	var kinds []string
	for sc.Scan() {
		var ev struct{ Type string }
		_ = json.Unmarshal(sc.Bytes(), &ev)
		kinds = append(kinds, ev.Type)
		if len(kinds) == 2 {
			go m.Simulate("personal")
		}
		if ev.Type == "alert" {
			break
		}
	}
	if got := strings.Join(kinds, " "); got != "state chats chats message alert" {
		t.Errorf("events came as %q", got)
	}
}

func TestPairMock(t *testing.T) {
	e := testEngine(t)
	if err := e.PairMock(10 * time.Millisecond); err != nil {
		t.Fatal(err)
	}
	e.CancelPairing()
	time.Sleep(80 * time.Millisecond)
	if s := e.State(); s.Mode != "" || s.Status.Code != "signed_out" {
		t.Fatalf("cancelled pairing still signed in: %+v", s)
	}
	if err := e.PairMock(10 * time.Millisecond); err != nil {
		t.Fatal(err)
	}
	for range 500 {
		if e.State().Status.Code == "connected" {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	if s := e.State(); s.Mode != "mock" || s.Status.Code != "connected" {
		t.Fatalf("pairing didn't finish: %+v", s)
	}
	if err := e.PairGoogle(nil); err == nil {
		t.Fatal("paired a second account on top of the first")
	}
	e.SignOut(context.Background())
	if err := e.PairGoogle(map[string]string{"SID": "x"}); err == nil {
		t.Fatal("accepted an unfinished sign-in")
	}
}

// ---- The real account, fed with the same kinds of data libgm delivers ----

type fakeSink struct {
	chats []*Chat
	sims  []SIM
	msgs  []*Message
	live  []bool
	codes []string
	ended string
}

func (f *fakeSink) SetChats(c []*Chat, _ bool) { f.chats = append(f.chats, c...) }
func (f *fakeSink) SetSIMs(s []SIM)            { f.sims = s }
func (f *fakeSink) SetStatus(c, _ string)      { f.codes = append(f.codes, c) }
func (f *fakeSink) GotMessage(m *Message, l bool) {
	f.msgs, f.live = append(f.msgs, m), append(f.live, l)
}
func (f *fakeSink) SessionChanged()       {}
func (f *fakeSink) SessionEnded(n string) { f.ended = n }

func testGoogle() (*Google, *fakeSink) {
	f := &fakeSink{}
	return buildGoogle(libgm.NewAuthData(), NewNetwork(nil), zerolog.Nop())(f).(*Google), f
}

func person(id, name, number string, me bool) *gmproto.Participant {
	return &gmproto.Participant{ID: &gmproto.SmallInfo{ParticipantID: id, Number: number}, FullName: name, FormattedNumber: number, IsMe: me, IsVisible: !me}
}

func textMessage(id, conv, from, text string, st gmproto.MessageStatusType) *gmproto.Message {
	return &gmproto.Message{MessageID: id, ConversationID: conv, ParticipantID: from, Timestamp: 1_790_000_000_123_456, Type: 4,
		MessageStatus: &gmproto.MessageStatus{Status: st},
		MessageInfo:   []*gmproto.MessageInfo{{Data: &gmproto.MessageInfo_MessageContent{MessageContent: &gmproto.MessageContent{Content: text}}}}}
}

func TestGoogleData(t *testing.T) {
	g, f := testGoogle()
	ctx := context.Background()
	g.handle(ctx, &gmproto.Settings{SIMCards: []*gmproto.SIMCard{
		{SIMParticipant: &gmproto.SIMParticipant{ID: "7"}, SIMData: &gmproto.SIMData{CarrierName: "Carrier B", SIMPayload: &gmproto.SIMPayload{Two: 2, SIMNumber: 2}}},
		{SIMParticipant: &gmproto.SIMParticipant{ID: "3"}, SIMData: &gmproto.SIMData{CarrierName: "Carrier A", SIMPayload: &gmproto.SIMPayload{Two: 2, SIMNumber: 1}}},
	}})
	if len(f.sims) != 2 || g.sim("7").GetSIMNumber() != 2 {
		t.Fatalf("SIMs came out as %+v", f.sims)
	}
	g.handle(ctx, &gmproto.Conversation{ConversationID: "c1", Name: "VM-FRSHCT-P", DefaultOutgoingID: "3", Status: gmproto.ConversationStatus_ACTIVE, Type: gmproto.ConversationType_SMS,
		LastMessageTimestamp: 1_790_000_000_123_456, Participants: []*gmproto.Participant{person("3", "Me", "+910000000000", true), person("20", "", "VM-FRSHCT-P", false)}})
	g.handle(ctx, &gmproto.Conversation{ConversationID: "c2", Name: "Trip", IsGroupChat: true, DefaultOutgoingID: "7", Status: gmproto.ConversationStatus_ACTIVE, Type: gmproto.ConversationType_RCS,
		Participants: []*gmproto.Participant{person("7", "Me", "+1", true), person("21", "Maya", "+12135550142", false), person("22", "Jonah", "+12135550117", false)}})
	g.handle(ctx, &gmproto.Conversation{ConversationID: "c3", Name: "Junk", Status: gmproto.ConversationStatus_SPAM_FOLDER})
	if len(f.chats) != 2 {
		t.Fatalf("got %d chats, want 2 with spam left out", len(f.chats))
	}
	if c := f.chats[0]; c.Category != Promotional || c.SIMID != "3" || c.Protocol != "sms" || c.Time != 1_790_000_000_123 || c.Address != "VM-FRSHCT-P" {
		t.Errorf("promo chat: %+v", c)
	}
	if c := f.chats[1]; c.Category != Personal || !c.Group || c.SIMID != "7" || c.Protocol != "rcs" || len(c.People) != 2 {
		t.Errorf("group chat: %+v", c)
	}

	in := textMessage("m1", "c2", "21", "hi", gmproto.MessageStatusType_INCOMING_COMPLETE)
	in.Reactions = []*gmproto.ReactionEntry{{Data: gmproto.MakeReactionData("👍"), ParticipantIDs: []string{"7", "22"}}}
	in.ReplyMessage = &gmproto.ReplyMessage{MessageID: "m0"}
	in.MessageInfo = append(in.MessageInfo, &gmproto.MessageInfo{Data: &gmproto.MessageInfo_MediaContent{MediaContent: &gmproto.MediaContent{MediaID: "med1", MimeType: "image/jpeg", DecryptionKey: []byte("k")}}})
	g.handle(ctx, &libgm.WrappedMessage{Message: in})
	g.handle(ctx, &libgm.WrappedMessage{Message: textMessage("m2", "c2", "7", "yo", gmproto.MessageStatusType_OUTGOING_DISPLAYED), IsOld: true})
	g.handle(ctx, &libgm.WrappedMessage{Message: textMessage("m3", "c2", "7", "x", gmproto.MessageStatusType_OUTGOING_FAILED_RECIPIENT_LOST_RCS)})
	g.handle(ctx, &libgm.WrappedMessage{Message: textMessage("m4", "c2", "", "Maya joined", gmproto.MessageStatusType_TOMBSTONE_PARTICIPANT_JOINED)})
	m := f.msgs[0]
	if m.FromMe || m.Sender != "Maya" || m.Status != "received" || m.ReplyTo != "m0" || len(m.Media) != 1 || m.Protocol != "rcs" {
		t.Errorf("incoming: %+v", m)
	}
	if len(m.Reactions) != 1 || !m.Reactions[0].Mine || strings.Join(m.Reactions[0].Names, ",") != "You,Jonah" {
		t.Errorf("reactions: %+v", m.Reactions)
	}
	if !f.msgs[1].FromMe || f.msgs[1].Status != "read" || f.msgs[1].SIMID != "7" || f.live[1] {
		t.Errorf("old outgoing: %+v live=%v", f.msgs[1], f.live[1])
	}
	if f.msgs[2].Status != "failed" || f.msgs[2].StatusNote == "" || !f.msgs[3].System || f.msgs[3].FromMe {
		t.Errorf("failed/system: %+v %+v", f.msgs[2], f.msgs[3])
	}

	g.handle(ctx, &events.PhoneNotResponding{})
	if f.codes[len(f.codes)-1] != "phone_offline" {
		t.Error("an unreachable phone isn't shown")
	}
	g.handle(ctx, &events.ListenFatalError{Error: events.ErrInvalidCredentials})
	if f.ended == "" {
		t.Error("being signed out isn't noticed")
	}
}

func TestSessionRoundTrip(t *testing.T) {
	v, _ := testVault(t)
	ad := libgm.NewAuthData()
	ad.SetCookies(map[string]string{"SID": "abc"})
	ad.Browser, ad.Mobile = &gmproto.Device{SourceID: "browser"}, &gmproto.Device{SourceID: "me@example.com"}
	ad.TachyonAuthToken = []byte("tok")
	if err := v.Save("session", ad); err != nil {
		t.Fatal(err)
	}
	build, err := LoadGoogle(v, NewNetwork(nil), zerolog.Nop())
	if err != nil {
		t.Fatal(err)
	}
	g := build(&fakeSink{}).(*Google)
	if g.Account() != "me@example.com" || g.Auth().Cookies["SID"] != "abc" || !bytes.Equal(g.Auth().RequestCrypto.AESKey, ad.RequestCrypto.AESKey) || g.Auth().RefreshKey == nil {
		t.Error("the session changed when saved and loaded")
	}
}

func TestDNSList(t *testing.T) {
	n := NewNetwork([]string{"192.168.1.1", "fe80::1%wlan0", "not-an-ip", "2001:4860:4860::8888"})
	if got := strings.Join(*n.dns.Load(), " "); got != "192.168.1.1:53 [fe80::1%wlan0]:53 [2001:4860:4860::8888]:53" {
		t.Error(got)
	}
}

func TestCleanNumber(t *testing.T) {
	if n, err := cleanNumber("+1 (213) 555-0142"); err != nil || n != "+12135550142" {
		t.Error(n, err)
	}
	for _, bad := range []string{"", "hello", "+1;ls", "12"} {
		if _, err := cleanNumber(bad); err == nil {
			t.Errorf("accepted %q", bad)
		}
	}
}

func TestPairErrors(t *testing.T) {
	offline := &url.Error{Op: "Get", URL: "https://messages.google.com", Err: &net.DNSError{Err: "no such host"}}
	for err, want := range map[error]string{
		fmt.Errorf("x: %w", offline):                         "Couldn't reach Google",
		fmt.Errorf("x: %w", libgm.ErrIncorrectEmoji):         "different emoji",
		fmt.Errorf("x: %w", events.ErrAttestationRequired):   "security check",
		fmt.Errorf("x: %w", events.ErrCallerNoPermission):    "doesn't allow this account",
		fmt.Errorf("x: %w", errors.New("something strange")): "Please try again",
	} {
		if got := pairError(err); !strings.Contains(got, want) {
			t.Errorf("%v gave %q", err, got)
		}
	}
}

func TestSettingsAreTidied(t *testing.T) {
	e := testEngine(t)
	d := e.State().Settings
	if d.TextSize != 100 || d.SwipeRight != "read" || d.SwipeLeft != "mute" || d.Categories == nil || d.Looks == nil {
		t.Fatalf("defaults: %+v", d)
	}
	err := e.SetSettings(Settings{TextSize: 900, SwipeLeft: "delete", Theme: "neon", Muted: map[string]bool{"a": true, "b": false},
		Looks:      map[string]Look{"a": {Color: "plum", Back: "dots"}, "b": {}, "c": {Color: "url(evil)"}},
		Categories: []OwnCategory{{ID: "1", Name: "  Family  ", Chats: []string{"x", "x", "y"}}, {ID: "1", Name: "Twice"}, {ID: "2", Name: " "}}})
	if err != nil {
		t.Fatal(err)
	}
	s := e.State().Settings
	if s.TextSize != 160 || s.SwipeLeft != "mute" || s.Theme != "system" || len(s.Muted) != 1 || len(s.Looks) != 1 || len(s.Categories) != 1 || s.Categories[0].Name != "Family" || len(s.Categories[0].Chats) != 2 {
		t.Errorf("tidied to %+v", s)
	}
	s.Muted["z"], s.Looks["z"], s.Categories[0].Chats[0] = true, Look{Color: "teal"}, "changed"
	if again := e.State().Settings; again.Muted["z"] || len(again.Looks) != 1 || again.Categories[0].Chats[0] != "x" {
		t.Error("a copy of the settings can change the real ones")
	}
	back := NewEngine(e.vault, NewNetwork(nil), zerolog.Nop()).State().Settings
	if back.TextSize != 160 || len(back.Categories) != 1 || back.Looks["a"].Back != "dots" {
		t.Errorf("after a restart: %+v", back)
	}
}

func TestAvatar(t *testing.T) {
	_, _, c := testServer(t)
	if code, b := c.do("GET", "/api/avatar?id=p1", nil, ""); code != 200 || !bytes.HasPrefix(b, []byte("\x89PNG")) {
		t.Error("no picture for someone who has one", code)
	}
	if code, _ := c.do("GET", "/api/avatar?id=p2", nil, ""); code != 404 {
		t.Error("someone without a picture gave", code)
	}
}
