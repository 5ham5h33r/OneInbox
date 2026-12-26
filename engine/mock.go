package main

import (
	"bytes"
	"context"
	"fmt"
	"image"
	"image/color"
	"image/png"
	"io"
	"sort"
	"strings"
	"sync"
	"time"
)

// Mock is a pretend account, so every screen can be used without signing in.
// All people, businesses and numbers in it are made up.
type Mock struct {
	sink  Sink
	mu    sync.Mutex
	ctx   context.Context
	chats map[string]*Chat
	msgs  map[string][]*Message
	files map[string]mockFile
	next  int
	speed time.Duration // how long pretend phone work takes
}

type mockFile struct {
	data []byte
	mime string
}

const (
	mockIndia = "sim-in"
	mockUS    = "sim-us"
)

func NewMock(s Sink) *Mock {
	m := &Mock{sink: s, chats: map[string]*Chat{}, msgs: map[string][]*Message{}, files: map[string]mockFile{}, speed: 600 * time.Millisecond, ctx: context.Background()}
	m.fill()
	return m
}

func (m *Mock) Account() string { return "Mock account" }

func (m *Mock) id(prefix string) string {
	m.next++
	return fmt.Sprintf("%s-%d", prefix, m.next)
}

func (m *Mock) add(c *Chat, addresses []string, msgs ...*Message) {
	names := []string{c.Name}
	c.Category = ClassifyChat(c.Group, addresses, names)
	if !c.Group && len(addresses) > 0 {
		c.Address = addresses[0]
	}
	c.ReadOnly = c.Category != Personal
	for _, x := range msgs {
		x.ID, x.ChatID, x.Protocol = m.id("msg"), c.ID, c.Protocol
		if x.FromMe {
			x.SIMID = c.SIMID
		}
		if x.Status == "" {
			x.Status = "received"
			if x.FromMe {
				x.Status = "read"
			}
		}
		if x.Media == nil {
			x.Media = []Media{}
		}
		if x.Reactions == nil {
			x.Reactions = []Reaction{}
		}
		m.msgs[c.ID] = append(m.msgs[c.ID], x)
	}
	m.chats[c.ID] = c
	m.refresh(c)
}

func (m *Mock) refresh(c *Chat) {
	list := m.msgs[c.ID]
	if len(list) == 0 {
		return
	}
	last := list[len(list)-1]
	c.Time, c.LastMessageID, c.PreviewFromMe = last.Time, last.ID, last.FromMe
	c.Preview = last.Text
	if c.Preview == "" && len(last.Media) > 0 {
		c.Preview = mediaLabel(last.Media[0].Mime)
	}
	if c.Group && !last.FromMe && last.Sender != "" {
		c.Preview = strings.Fields(last.Sender)[0] + ": " + c.Preview
	}
}

func (m *Mock) fill() {
	now := time.Now()
	ago := func(d time.Duration) int64 { return now.Add(-d).UnixMilli() }
	hour, day := time.Hour, 24*time.Hour

	m.files["trail"] = mockFile{mockPhoto(), "image/png"}
	photo := Media{ID: "trail", Mime: "image/png", Name: "trail.png", Width: 960, Height: 640, Size: int64(len(m.files["trail"].data))}

	m.add(&Chat{ID: "hike", Name: "Sunday hike", Group: true, Protocol: "rcs", SIMID: mockUS, Unread: true, Pinned: true,
		People: []Person{{"p1", "Maya Torres", "+1 213 555 0142"}, {"p2", "Jonah Reed", "+1 213 555 0117"}, {"p3", "Priya Nair", "+1 310 555 0168"}}}, nil,
		&Message{Time: ago(5 * hour), Sender: "Maya Torres", Text: "Trailhead at 8? Parking fills up fast"},
		&Message{Time: ago(5*hour - 4*time.Minute), FromMe: true, Text: "8 works. I can bring one more person"},
		&Message{Time: ago(3 * hour), Sender: "Jonah Reed", Text: "This is from last time", Media: []Media{photo}, Reactions: []Reaction{{"😍", []string{"Maya Torres", "You"}, true}}},
		&Message{Time: ago(12 * time.Minute), Sender: "Priya Nair", Text: "I'm on an iPhone so tell me if this comes through weird"},
	)
	m.add(&Chat{ID: "amma", Name: "Amma", Protocol: "sms", SIMID: mockIndia, People: []Person{{"p4", "Amma", "+91 98450 00121"}}}, []string{"+919845000121"},
		&Message{Time: ago(26 * hour), Text: "Did you eat?"},
		&Message{Time: ago(25 * hour), FromMe: true, Text: "Yes, just now. Call you tonight"},
	)
	m.add(&Chat{ID: "leo", Name: "Leo Park", Protocol: "rcs", SIMID: mockUS, Unread: true, People: []Person{{"p5", "Leo Park", "+1 424 555 0190"}}}, []string{"+14245550190"},
		&Message{Time: ago(2*hour + 5*time.Minute), FromMe: true, Text: "Are we still on for Tuesday?"},
		&Message{Time: ago(2 * hour), Text: "Yes! 6:30, same place", Reactions: []Reaction{}},
		&Message{Time: ago(40 * time.Minute), Text: "Can you bring the charger I left at yours", ReplyTo: ""},
	)
	m.add(&Chat{ID: "shop", Name: "VM-FRSHCT-P", Protocol: "sms", SIMID: mockIndia, Unread: true, People: []Person{{"p6", "VM-FRSHCT-P", "VM-FRSHCT-P"}}}, []string{"VM-FRSHCT-P"},
		&Message{Time: ago(3 * day), Text: "Weekend sale: 40% off fruit and vegetables. Reply STOP to opt out."},
		&Message{Time: ago(25 * time.Minute), Text: "Flat Rs 150 off on orders above Rs 699. Ends tonight."},
	)
	m.add(&Chat{ID: "loan", Name: "AD-QKCASH-P", Protocol: "sms", SIMID: mockIndia, Unread: true, People: []Person{{"p7", "AD-QKCASH-P", "AD-QKCASH-P"}}}, []string{"AD-QKCASH-P"},
		&Message{Time: ago(6 * hour), Text: "You are pre-approved for a personal loan. Apply today."},
	)
	m.add(&Chat{ID: "bank", Name: "AX-NVBANK-T", Protocol: "sms", SIMID: mockIndia, Unread: true, People: []Person{{"p8", "AX-NVBANK-T", "AX-NVBANK-T"}}}, []string{"AX-NVBANK-T"},
		&Message{Time: ago(2 * day), Text: "Rs 1,240.00 debited from a/c XX4821 at METRO STORE."},
		&Message{Time: ago(18 * time.Minute), Text: "482913 is your one-time password for net banking. Do not share it with anyone."},
	)
	m.add(&Chat{ID: "courier", Name: "JD-PRCLGO-S", Protocol: "sms", SIMID: mockIndia, People: []Person{{"p9", "JD-PRCLGO-S", "JD-PRCLGO-S"}}}, []string{"JD-PRCLGO-S"},
		&Message{Time: ago(9 * hour), Text: "Your parcel 77120 is out for delivery and will arrive by 7 PM."},
	)
	m.add(&Chat{ID: "govt", Name: "VK-CIVICS-G", Protocol: "sms", SIMID: mockIndia, People: []Person{{"p10", "VK-CIVICS-G", "VK-CIVICS-G"}}}, []string{"VK-CIVICS-G"},
		&Message{Time: ago(4 * day), Text: "Heavy rain expected in your district tomorrow. Avoid low-lying roads."},
	)
	m.add(&Chat{ID: "code", Name: "72975", Protocol: "sms", SIMID: mockUS, People: []Person{{"p11", "72975", "72975"}}}, []string{"72975"},
		&Message{Time: ago(30 * hour), Text: "Your verification code is 310 442."},
	)
	var long []*Message
	for i := 90; i > 0; i-- {
		x := &Message{Time: ago(10*day + time.Duration(i)*time.Hour), Text: fmt.Sprintf("Practice note %d", 91-i)}
		if i%3 == 0 {
			x.FromMe = true
		}
		long = append(long, x)
	}
	m.add(&Chat{ID: "band", Name: "Tomas Lindqvist", Protocol: "rcs", SIMID: mockUS, People: []Person{{"p12", "Tomas Lindqvist", "+1 626 555 0133"}}}, []string{"+16265550133"}, long...)
}

func mockPhoto() []byte {
	const w, h = 960, 640
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	ridge := func(x, base, a, b int) int { return base + ((x*a)%197-98)*b/98 + ((x*x)/900)%23 }
	for x := 0; x < w; x++ {
		far, near := ridge(x/3, 330, 7, 26), ridge(x/2, 450, 5, 34)
		for y := 0; y < h; y++ {
			c := color.RGBA{uint8(246 - y/8), uint8(205 - y/10), uint8(160 + y/9), 255}
			if dx, dy := x-690, y-190; dx*dx+dy*dy < 52*52 {
				c = color.RGBA{255, 240, 214, 255}
			}
			if y > far {
				c = color.RGBA{112, 128, 148, 255}
			}
			if y > near {
				c = color.RGBA{47, 72, 70, 255}
			}
			img.Set(x, y, c)
		}
	}
	var buf bytes.Buffer
	_ = png.Encode(&buf, img)
	return buf.Bytes()
}

func (m *Mock) list() []*Chat {
	out := make([]*Chat, 0, len(m.chats))
	for _, c := range m.chats {
		cp := *c
		out = append(out, &cp)
	}
	return out
}

func (m *Mock) Start(ctx context.Context) {
	m.mu.Lock()
	m.ctx = ctx
	chats := m.list()
	m.mu.Unlock()
	m.sink.SetSIMs([]SIM{
		{ID: mockIndia, Slot: 1, Carrier: "Mock India", Number: "+91 98450 00999"},
		{ID: mockUS, Slot: 2, Carrier: "Mock US", Number: "+1 213 555 0100", RCS: true},
	})
	m.sink.SetChats(chats, true)
	m.sink.SetStatus("connected", "")
}

func (m *Mock) Stop() {}

func copyMessage(x *Message) *Message {
	cp := *x
	cp.Media = append([]Media{}, x.Media...)
	cp.Reactions = append([]Reaction{}, x.Reactions...)
	return &cp
}

func (m *Mock) Messages(_ context.Context, chatID, cursor string) (*Page, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	list, ok := m.msgs[chatID]
	if !ok {
		return nil, errNotFound
	}
	end := len(list)
	if cursor != "" {
		for i, x := range list {
			if x.ID == cursor {
				end = i
			}
		}
	}
	start := max(0, end-40)
	page := &Page{Messages: []*Message{}}
	for _, x := range list[start:end] {
		page.Messages = append(page.Messages, copyMessage(x))
	}
	if start > 0 {
		page.Cursor = list[start].ID
	}
	return page, nil
}

// push stores a message and tells the engine about it.
func (m *Mock) push(chatID string, x *Message) {
	m.mu.Lock()
	c := m.chats[chatID]
	if c == nil {
		m.mu.Unlock()
		return
	}
	x.ID, x.ChatID, x.Protocol, x.Time = m.id("msg"), chatID, c.Protocol, time.Now().UnixMilli()
	if x.Media == nil {
		x.Media = []Media{}
	}
	if x.Reactions == nil {
		x.Reactions = []Reaction{}
	}
	m.msgs[chatID] = append(m.msgs[chatID], x)
	if x.FromMe {
		x.SIMID = c.SIMID
	} else {
		c.Unread = true
	}
	m.refresh(c)
	chat, msg := *c, copyMessage(x)
	m.mu.Unlock()
	m.sink.SetChats([]*Chat{&chat}, false)
	m.sink.GotMessage(msg, true)
}

func (m *Mock) wait(d time.Duration) bool {
	m.mu.Lock()
	ctx := m.ctx
	m.mu.Unlock()
	select {
	case <-ctx.Done():
		return false
	case <-time.After(d):
		return true
	}
}

func (m *Mock) Send(_ context.Context, out Outgoing) error {
	m.mu.Lock()
	c := m.chats[out.ChatID]
	if c == nil {
		m.mu.Unlock()
		return errNotFound
	}
	if out.SIMID != "" {
		c.SIMID = out.SIMID
	}
	x := &Message{FromMe: true, Text: out.Text, ReplyTo: out.ReplyTo, TmpID: out.TmpID, Status: "sending"}
	if out.File != nil {
		id := m.id("file")
		m.files[id] = mockFile{out.File, out.Mime}
		x.Media = []Media{{ID: id, Mime: out.Mime, Name: out.Name, Size: int64(len(out.File))}}
	}
	person, protocol := "", c.Protocol
	if len(c.People) > 0 {
		person = c.People[0].Name
	}
	m.mu.Unlock()
	m.push(out.ChatID, x)
	go func() {
		steps := []string{"sent", "delivered", "read"}
		if protocol == "sms" {
			steps = steps[:1]
		}
		if strings.EqualFold(strings.TrimSpace(out.Text), "fail") {
			steps = []string{"failed"}
		}
		for _, s := range steps {
			if !m.wait(m.speed) {
				return
			}
			m.mu.Lock()
			x.Status = s
			if s == "failed" {
				x.StatusNote = "This is what a failed message looks like."
			}
			msg := copyMessage(x)
			m.mu.Unlock()
			m.sink.GotMessage(msg, true)
		}
		if steps[0] != "failed" && m.wait(2*m.speed) {
			m.push(out.ChatID, &Message{Sender: person, Text: "Mock reply to: " + firstOf(out.Text, "your file"), Status: "received"})
		}
	}()
	return nil
}

func firstOf(a, b string) string {
	if strings.TrimSpace(a) != "" {
		return a
	}
	return b
}

func (m *Mock) MarkRead(_ context.Context, chatID, _ string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if c := m.chats[chatID]; c != nil {
		c.Unread = false
		return nil
	}
	return errNotFound
}

func (m *Mock) React(_ context.Context, chatID, messageID, emoji string, remove bool) error {
	m.mu.Lock()
	var found *Message
	for _, x := range m.msgs[chatID] {
		if x.ID == messageID {
			found = x
		}
	}
	if found == nil {
		m.mu.Unlock()
		return errNotFound
	}
	var kept []Reaction
	for _, r := range found.Reactions {
		names := []string{}
		for _, n := range r.Names {
			if n != "You" {
				names = append(names, n)
			}
		}
		if len(names) > 0 {
			kept = append(kept, Reaction{r.Emoji, names, false})
		}
	}
	if !remove {
		added := false
		for i := range kept {
			if kept[i].Emoji == emoji {
				kept[i].Names, kept[i].Mine, added = append(kept[i].Names, "You"), true, true
			}
		}
		if !added {
			kept = append(kept, Reaction{emoji, []string{"You"}, true})
		}
	}
	found.Reactions = kept
	msg := copyMessage(found)
	m.mu.Unlock()
	m.sink.GotMessage(msg, true)
	return nil
}

func (m *Mock) NewChat(_ context.Context, numbers []string, name string) (string, error) {
	m.mu.Lock()
	for _, c := range m.chats {
		if len(numbers) == 1 && !c.Group && len(c.People) == 1 && samePhone(c.People[0].Number, numbers[0]) {
			m.mu.Unlock()
			return c.ID, nil
		}
	}
	c := &Chat{ID: m.id("chat"), Protocol: "rcs", SIMID: mockUS, Group: len(numbers) > 1, Time: time.Now().UnixMilli(), Category: Personal}
	for i, n := range numbers {
		who := n
		for _, k := range m.contacts() {
			if samePhone(k.Number, n) {
				who = k.Name
			}
		}
		c.People = append(c.People, Person{fmt.Sprintf("%s-%d", c.ID, i), who, n})
	}
	c.Name = name
	if c.Name == "" {
		var names []string
		for _, p := range c.People {
			names = append(names, p.Name)
		}
		c.Name = strings.Join(names, ", ")
	}
	if !c.Group {
		c.Address = numbers[0]
	}
	m.chats[c.ID], m.msgs[c.ID] = c, []*Message{}
	cp := *c
	m.mu.Unlock()
	m.sink.SetChats([]*Chat{&cp}, false)
	return cp.ID, nil
}

func samePhone(a, b string) bool {
	d := func(s string) string {
		out := strings.Map(func(r rune) rune {
			if r >= '0' && r <= '9' {
				return r
			}
			return -1
		}, s)
		if len(out) > 10 {
			out = out[len(out)-10:]
		}
		return out
	}
	return d(a) != "" && d(a) == d(b)
}

func (m *Mock) contacts() []Contact {
	seen, out := map[string]bool{}, []Contact{{"Dana Whitfield", "+1 818 555 0175"}, {"Ravi Menon", "+91 98860 00147"}}
	for _, c := range m.chats {
		if c.Category != Personal {
			continue
		}
		for _, p := range c.People {
			if !seen[p.Number] && p.Name != p.Number {
				seen[p.Number] = true
				out = append(out, Contact{p.Name, p.Number})
			}
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Name < out[j].Name })
	return out
}

func (m *Mock) Contacts(context.Context) ([]Contact, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.contacts(), nil
}

func (m *Mock) OpenMedia(_ context.Context, id string) (io.ReadCloser, string, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	f, ok := m.files[id]
	if !ok {
		return nil, "", errNotFound
	}
	return io.NopCloser(bytes.NewReader(f.data)), f.mime, nil
}

// Avatar draws a simple picture for a few people. The rest have none, as in real life.
func (m *Mock) Avatar(_ context.Context, personID string) ([]byte, error) {
	looks := map[string][3]color.RGBA{
		"p1": {{238, 190, 120, 255}, {196, 132, 98, 255}, {60, 74, 104, 255}},
		"p4": {{178, 214, 200, 255}, {150, 98, 72, 255}, {150, 60, 78, 255}},
		"p5": {{170, 196, 232, 255}, {228, 184, 150, 255}, {52, 96, 84, 255}},
	}
	c, ok := looks[personID]
	if !ok {
		return nil, errNotFound
	}
	const n = 160
	img := image.NewRGBA(image.Rect(0, 0, n, n))
	for y := range n {
		for x := range n {
			px := c[0]
			if dx, dy := x-80, y-172; dx*dx+dy*dy < 68*68 {
				px = c[2]
			}
			if dx, dy := x-80, y-68; dx*dx+dy*dy < 34*34 {
				px = c[1]
			}
			img.Set(x, y, px)
		}
	}
	var buf bytes.Buffer
	err := png.Encode(&buf, img)
	return buf.Bytes(), err
}

func (m *Mock) Wake(context.Context)         {}
func (m *Mock) Unpair(context.Context) error { return nil }

// Simulate makes a pretend message arrive, for trying out alerts and filters.
func (m *Mock) Simulate(kind string) error {
	switch kind {
	case "promo":
		m.push("shop", &Message{Text: "New offer: buy 2 get 1 free on snacks today.", Status: "received"})
	case "otp":
		m.push("bank", &Message{Text: "730164 is your one-time password. It is valid for 5 minutes.", Status: "received"})
	case "personal":
		m.push("leo", &Message{Sender: "Leo Park", Text: "Running 10 minutes late, sorry!", Status: "received"})
	case "group":
		m.push("hike", &Message{Sender: "Maya Torres", Text: "Weather looks good for Sunday", Status: "received"})
	case "offline":
		m.sink.SetStatus("phone_offline", "")
	case "online":
		m.sink.SetStatus("connected", "")
	default:
		return errNotFound
	}
	return nil
}
