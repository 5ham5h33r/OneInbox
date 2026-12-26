package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/rs/zerolog"

	"go.mau.fi/mautrix-gmessages/pkg/libgm"
	"go.mau.fi/mautrix-gmessages/pkg/libgm/events"
	"go.mau.fi/mautrix-gmessages/pkg/libgm/gmproto"
	"go.mau.fi/mautrix-gmessages/pkg/libgm/util"
)

// Google is the real account: it talks to Google Messages on the phone through libgm.
type Google struct {
	sink Sink
	log  zerolog.Logger
	cli  *libgm.Client

	mu     sync.Mutex
	ctx    context.Context
	convs  map[string]*gmproto.Conversation
	sims   map[string]*gmproto.SIMCard // by the ID that stands for you on that SIM
	self   map[string]bool
	media  map[string]*gmproto.MediaContent
	faces  map[string][]byte // contact pictures; an empty one means there isn't one
	syncAt time.Time
	resetN int

	queue chan any
}

func browserDetails() *gmproto.BrowserDetails {
	return &gmproto.BrowserDetails{
		UserAgent:   util.BrowserDetailsMessage.UserAgent,
		BrowserType: gmproto.BrowserType_OTHER,
		OS:          "OneInbox", // the name shown under Device pairing in Google Messages
		DeviceType:  gmproto.DeviceType_TABLET,
	}
}

func newClient(ad *libgm.AuthData, n *Network, log zerolog.Logger) *libgm.Client {
	c := libgm.NewClient(ad, nil, log.With().Str("part", "libgm").Logger(), n.HTTP())
	c.BrowserDetails = browserDetails()
	return c
}

func buildGoogle(ad *libgm.AuthData, n *Network, log zerolog.Logger) func(Sink) Backend {
	return func(s Sink) Backend {
		g := &Google{sink: s, log: log, cli: newClient(ad, n, log), convs: map[string]*gmproto.Conversation{},
			sims: map[string]*gmproto.SIMCard{}, self: map[string]bool{"1": true}, media: map[string]*gmproto.MediaContent{}, faces: map[string][]byte{}, queue: make(chan any, 4096), ctx: context.Background()}
		// libgm needs this handler to return quickly, so the work happens in run().
		g.cli.SetEventHandler(func(evt any) {
			select {
			case g.queue <- evt:
			default:
				log.Error().Msg("Too many events waiting, dropping one")
			}
		})
		return g
	}
}

func LoadGoogle(v *Vault, n *Network, log zerolog.Logger) (func(Sink) Backend, error) {
	ad := &libgm.AuthData{}
	ok, err := v.Load("session", ad)
	if err != nil {
		return nil, err
	} else if !ok || ad.Browser == nil || ad.RequestCrypto == nil || ad.RefreshKey == nil {
		return nil, errors.New("no usable session")
	}
	return buildGoogle(ad, n, log), nil
}

func (g *Google) Auth() *libgm.AuthData { return g.cli.AuthData }

func (g *Google) Account() string {
	if m := g.cli.AuthData.Mobile; m != nil {
		return m.GetSourceID()
	}
	return "Google account"
}

func (g *Google) Start(ctx context.Context) {
	g.mu.Lock()
	g.ctx = ctx
	g.mu.Unlock()
	go g.run(ctx)
	go func() {
		for wait := 5 * time.Second; ; wait = min(wait*2, 5*time.Minute) {
			err := g.cli.Connect(g.log.WithContext(ctx))
			if err == nil {
				break
			}
			if g.endIfSignedOut(err) {
				return
			}
			g.log.Error().Err(err).Msg("Couldn't connect")
			g.sink.SetStatus("offline", "Couldn't reach Google. Trying again.")
			if !sleep(ctx, wait) {
				return
			}
		}
		g.sync(ctx)
	}()
}

func (g *Google) Stop() { g.cli.Disconnect() }

func sleep(ctx context.Context, d time.Duration) bool {
	select {
	case <-ctx.Done():
		return false
	case <-time.After(d):
		return true
	}
}

// sync loads the inbox, retrying while the phone is unreachable.
func (g *Google) sync(ctx context.Context) {
	for wait := 5 * time.Second; ctx.Err() == nil; wait = min(wait*2, 5*time.Minute) {
		g.mu.Lock()
		if time.Since(g.syncAt) < 5*time.Second {
			g.mu.Unlock()
			return
		}
		g.syncAt = time.Now()
		g.mu.Unlock()
		reqCtx, cancel := context.WithTimeout(ctx, 90*time.Second)
		resp, err := g.cli.ListConversations(reqCtx, &gmproto.ListConversationsRequest{Count: 150, Folder: gmproto.ListConversationsRequest_INBOX})
		cancel()
		if err == nil {
			g.addConversations(resp.GetConversations(), true)
			g.sink.SetStatus("connected", "")
			return
		}
		g.log.Warn().Err(err).Msg("Couldn't load the inbox")
		if g.endIfSignedOut(err) {
			return
		}
		g.sink.SetStatus("phone_offline", "")
		if !sleep(ctx, max(wait, 6*time.Second)) {
			return
		}
	}
}

func hidden(st gmproto.ConversationStatus) bool {
	switch st {
	case gmproto.ConversationStatus_UNKNOWN_CONVERSATION_STATUS, gmproto.ConversationStatus_ACTIVE:
		return false
	}
	return true
}

func (g *Google) addConversations(convs []*gmproto.Conversation, full bool) {
	var out []*Chat
	g.mu.Lock()
	for _, c := range convs {
		if c.GetConversationID() == "" {
			continue
		}
		g.convs[c.GetConversationID()] = c
		for _, p := range c.GetParticipants() {
			if p.GetIsMe() {
				g.self[p.GetID().GetParticipantID()] = true
			}
		}
		if !hidden(c.GetStatus()) {
			out = append(out, toChat(c))
		}
	}
	g.mu.Unlock()
	g.sink.SetChats(out, full)
}

func toChat(c *gmproto.Conversation) *Chat {
	out := &Chat{
		ID: c.GetConversationID(), Name: c.GetName(), Group: c.GetIsGroupChat(), Protocol: "sms", SIMID: c.GetDefaultOutgoingID(),
		Preview: c.GetLatestMessage().GetDisplayContent(), PreviewFromMe: c.GetLatestMessage().GetFromMe() != 0,
		Time: c.GetLastMessageTimestamp() / 1000, Unread: c.GetUnread(), Pinned: c.GetPinned(), ReadOnly: c.GetReadOnly(),
		LastMessageID: c.GetLatestMessageID(), People: []Person{},
	}
	if c.GetType() == gmproto.ConversationType_RCS {
		out.Protocol = "rcs"
	}
	var addresses []string
	names := []string{c.GetName()}
	for _, p := range c.GetParticipants() {
		if p.GetIsMe() || !p.GetIsVisible() {
			continue
		}
		number := firstOf(p.GetFormattedNumber(), p.GetID().GetNumber())
		name := firstOf(p.GetFullName(), firstOf(p.GetFirstName(), number))
		out.People = append(out.People, Person{p.GetID().GetParticipantID(), name, number})
		addresses = append(addresses, p.GetID().GetNumber(), p.GetFormattedNumber())
		names = append(names, p.GetFullName(), p.GetFirstName())
	}
	out.Category = ClassifyChat(out.Group, slices.DeleteFunc(addresses, func(s string) bool { return s == "" }), names)
	if !out.Group && len(out.People) > 0 {
		out.Address = out.People[0].Number
	}
	if out.Name == "" {
		out.Name = firstOf(out.Address, "Unknown")
	}
	return out
}

// run handles everything the phone sends, one at a time and in order.
func (g *Google) run(ctx context.Context) {
	for {
		select {
		case <-ctx.Done():
			return
		case evt := <-g.queue:
			g.handle(ctx, evt)
		}
	}
}

func (g *Google) handle(ctx context.Context, raw any) {
	switch evt := raw.(type) {
	case *gmproto.Conversation:
		g.addConversations([]*gmproto.Conversation{evt}, false)
	case *libgm.WrappedMessage:
		g.handleMessage(ctx, evt)
	case *gmproto.Settings:
		g.handleSettings(evt)
	case *gmproto.UserAlertEvent:
		g.handleAlert(ctx, evt.GetAlertType())
	case *events.AuthTokenRefreshed, *events.CookiesUpdated:
		g.sink.SessionChanged()
	case *events.PhoneNotResponding:
		g.sink.SetStatus("phone_offline", "")
	case *events.PhoneRespondingAgain:
		g.sink.SetStatus("connected", "")
		go g.sync(ctx)
	case *events.ListenTemporaryError:
		g.log.Warn().Err(evt.Error).Msg("Connection dropped")
		g.sink.SetStatus("offline", "No connection. Trying again.")
	case *events.ListenRecovered:
		g.sink.SetStatus("connected", "")
		go g.sync(ctx)
	case *events.ListenFatalError:
		g.log.Error().Err(evt.Error).Msg("Connection ended")
		if !g.endIfSignedOut(evt.Error) {
			g.sink.SetStatus("error", "The connection stopped. Tap to try again.")
		}
	case *events.PingFailed:
		if !g.endIfSignedOut(evt.Error) && evt.ErrorCount > 1 {
			g.sink.SetStatus("offline", "No connection. Trying again.")
		}
	case *events.NoDataReceived:
		go func() {
			if err := g.cli.SetActiveSession(ctx); err != nil {
				g.log.Warn().Err(err).Msg("Couldn't refresh the session")
			}
			g.sync(ctx)
		}()
	case *events.HackySetActiveMayFail:
		go func() {
			if sleep(ctx, 7*time.Second) {
				_ = g.cli.SetActiveSession(ctx)
			}
		}()
	case *events.GaiaLoggedOut, *gmproto.RevokePairData:
		g.sink.SessionEnded("OneInbox was unpaired from your phone. Sign in again to reconnect.")
	case *events.AccountChange:
		if !evt.IsFake {
			g.log.Warn().Msg("Google Messages switched to another account")
		}
	}
}

func (g *Google) endIfSignedOut(err error) bool {
	switch {
	case err == nil:
		return false
	case errors.Is(err, events.ErrRequestedEntityNotFound), errors.Is(err, libgm.ErrPairingKeysRejected):
		g.sink.SessionEnded("OneInbox was unpaired from your phone. Sign in again to reconnect.")
	case errors.Is(err, events.ErrInvalidCredentials):
		g.sink.SessionEnded("Google signed OneInbox out. Sign in again to reconnect.")
	default:
		return false
	}
	return true
}

func (g *Google) handleAlert(ctx context.Context, kind gmproto.AlertType) {
	switch kind {
	case gmproto.AlertType_BROWSER_ACTIVE:
		g.mu.Lock()
		g.resetN = 0
		g.mu.Unlock()
		g.sink.SetStatus("connected", "")
		go g.sync(ctx)
	case gmproto.AlertType_BROWSER_INACTIVE:
		g.sink.SetStatus("inactive", "Messages is open on another device.")
	case gmproto.AlertType_BROWSER_INACTIVE_FROM_TIMEOUT, gmproto.AlertType_BROWSER_INACTIVE_FROM_INACTIVITY:
		// Come back on our own, more slowly each time so two devices don't fight.
		g.mu.Lock()
		g.resetN++
		wait := time.Duration(min(g.resetN*g.resetN, 30)) * 10 * time.Second
		g.mu.Unlock()
		go func() {
			if sleep(ctx, wait) {
				_ = g.cli.SetActiveSession(ctx)
			}
		}()
	}
}

func (g *Google) handleSettings(s *gmproto.Settings) {
	if s.GetSIMCards() == nil {
		return
	}
	out := []SIM{}
	g.mu.Lock()
	g.sims = map[string]*gmproto.SIMCard{}
	for _, c := range s.GetSIMCards() {
		id := c.GetSIMParticipant().GetID()
		g.sims[id], g.self[id] = c, true
		d := c.GetSIMData()
		out = append(out, SIM{ID: id, Slot: int(d.GetSIMPayload().GetSIMNumber()), Carrier: firstOf(d.GetCarrierName(), "SIM"),
			Number: d.GetFormattedPhoneNumber(), RCS: c.GetRCSChats().GetEnabled()})
	}
	g.mu.Unlock()
	g.sink.SetSIMs(out)
}

func (g *Google) handleMessage(ctx context.Context, w *libgm.WrappedMessage) {
	id := w.GetConversationID()
	g.mu.Lock()
	conv := g.convs[id]
	g.mu.Unlock()
	if conv == nil && !w.IsOld {
		reqCtx, cancel := context.WithTimeout(ctx, 30*time.Second)
		c, err := g.cli.GetConversation(reqCtx, id)
		cancel()
		if err != nil || c == nil {
			g.log.Warn().Err(err).Msg("Message for a chat that couldn't be loaded")
		} else {
			g.addConversations([]*gmproto.Conversation{c}, false)
			conv = c
		}
	}
	if m := g.toMessage(conv, w.Message); m != nil {
		g.sink.GotMessage(m, !w.IsOld)
	}
}

func messageStatus(s gmproto.MessageStatusType) (code, note string) {
	switch s {
	case gmproto.MessageStatusType_OUTGOING_COMPLETE:
		return "sent", ""
	case gmproto.MessageStatusType_OUTGOING_DELIVERED:
		return "delivered", ""
	case gmproto.MessageStatusType_OUTGOING_DISPLAYED:
		return "read", ""
	case gmproto.MessageStatusType_OUTGOING_FAILED_TOO_LARGE:
		return "failed", "The file is too large."
	case gmproto.MessageStatusType_OUTGOING_FAILED_RECIPIENT_LOST_RCS:
		return "failed", "They no longer have RCS."
	case gmproto.MessageStatusType_INCOMING_YET_TO_MANUAL_DOWNLOAD, gmproto.MessageStatusType_INCOMING_RETRYING_MANUAL_DOWNLOAD,
		gmproto.MessageStatusType_INCOMING_MANUAL_DOWNLOADING, gmproto.MessageStatusType_INCOMING_RETRYING_AUTO_DOWNLOAD,
		gmproto.MessageStatusType_INCOMING_AUTO_DOWNLOADING, gmproto.MessageStatusType_INCOMING_AWAITING_AUTO_DOWNLOAD:
		return "downloading", "Downloading on your phone."
	case gmproto.MessageStatusType_INCOMING_FAILED_TO_DECRYPT, gmproto.MessageStatusType_INCOMING_DECRYPTION_ABORTED:
		return "received", "Your phone couldn't decrypt this message."
	case gmproto.MessageStatusType_INCOMING_DOWNLOAD_FAILED, gmproto.MessageStatusType_INCOMING_EXPIRED_OR_NOT_AVAILABLE,
		gmproto.MessageStatusType_INCOMING_DOWNLOAD_CANCELED, gmproto.MessageStatusType_INCOMING_DOWNLOAD_FAILED_TOO_LARGE,
		gmproto.MessageStatusType_INCOMING_DOWNLOAD_FAILED_SIM_HAS_NO_DATA:
		return "received", "Your phone couldn't download this message."
	}
	if n := int(s); n > 0 && n < 100 {
		if strings.Contains(s.String(), "FAILED") || s == gmproto.MessageStatusType_OUTGOING_CANCELED || s == gmproto.MessageStatusType_OUTGOING_RESTRICTED {
			return "failed", ""
		}
		return "sending", ""
	}
	return "received", ""
}

func (g *Google) toMessage(conv *gmproto.Conversation, msg *gmproto.Message) *Message {
	st := msg.GetMessageStatus().GetStatus()
	out := &Message{ID: msg.GetMessageID(), ChatID: msg.GetConversationID(), Time: msg.GetTimestamp() / 1000, TmpID: msg.GetTmpID(),
		Media: []Media{}, Reactions: []Reaction{}, ReplyTo: msg.GetReplyMessage().GetMessageID(), Protocol: "sms"}
	if out.ID == "" {
		return nil
	}
	if msg.GetType() == 4 {
		out.Protocol = "rcs"
	}
	out.Status, out.StatusNote = messageStatus(st)
	out.Deleted = st == gmproto.MessageStatusType_MESSAGE_DELETED
	out.System = st >= 200 && st < 300
	out.FromMe = st > 0 && st < 100

	names := map[string]string{}
	for _, p := range conv.GetParticipants() {
		names[p.GetID().GetParticipantID()] = firstOf(p.GetFullName(), firstOf(p.GetFormattedNumber(), p.GetID().GetNumber()))
	}
	if !out.FromMe {
		p := msg.GetSenderParticipant()
		out.Sender = firstOf(names[msg.GetParticipantID()], firstOf(p.GetFullName(), p.GetFormattedNumber()))
	}
	var text []string
	if msg.GetSubject() != "" {
		text = append(text, msg.GetSubject())
	}
	g.mu.Lock()
	defer g.mu.Unlock()
	if out.FromMe && g.sims[msg.GetParticipantID()] != nil {
		out.SIMID = msg.GetParticipantID()
	}
	for _, part := range msg.GetMessageInfo() {
		switch d := part.GetData().(type) {
		case *gmproto.MessageInfo_MessageContent:
			if t := d.MessageContent.GetContent(); t != "" {
				text = append(text, t)
			}
		case *gmproto.MessageInfo_LocationContent:
			text = append(text, d.LocationContent.GetMessageContent().GetContent())
		case *gmproto.MessageInfo_MediaContent:
			mc := d.MediaContent
			id := firstOf(mc.GetMediaID(), mc.GetThumbnailMediaID())
			if id == "" {
				if out.StatusNote == "" {
					out.StatusNote = "Open Google Messages to load this attachment."
				}
				continue
			}
			g.media[id] = mc
			mime := mc.GetMimeType()
			if mime == "" {
				mime = libgm.FormatToMediaType[mc.GetFormat()].Format
			}
			out.Media = append(out.Media, Media{ID: id, Mime: mime, Name: mc.GetMediaName(), Size: mc.GetSize(), Width: mc.GetDimensions().GetWidth(), Height: mc.GetDimensions().GetHeight()})
		}
	}
	out.Text = strings.Join(text, "\n")
	if l := msg.GetLinkPreview(); l.GetURL() != "" && l.GetTitle() != "" {
		out.Link = &Link{l.GetURL(), l.GetTitle(), l.GetDescription()}
	}
	for _, r := range msg.GetReactions() {
		emoji := r.GetData().GetUnicode()
		if emoji == "" {
			emoji = r.GetData().GetType().Unicode()
		}
		if emoji == "" {
			continue
		}
		rx := Reaction{Emoji: emoji, Names: []string{}}
		for _, id := range r.GetParticipantIDs() {
			if g.self[id] {
				rx.Mine = true
				rx.Names = append(rx.Names, "You")
			} else {
				rx.Names = append(rx.Names, firstOf(names[id], "Someone"))
			}
		}
		out.Reactions = append(out.Reactions, rx)
	}
	return out
}

func (g *Google) conv(id string) (*gmproto.Conversation, error) {
	g.mu.Lock()
	defer g.mu.Unlock()
	if c := g.convs[id]; c != nil {
		return c, nil
	}
	return nil, errNotFound
}

func (g *Google) sim(id string) *gmproto.SIMPayload {
	g.mu.Lock()
	defer g.mu.Unlock()
	return g.sims[id].GetSIMData().GetSIMPayload()
}

func (g *Google) Messages(ctx context.Context, chatID, cursor string) (*Page, error) {
	conv, err := g.conv(chatID)
	if err != nil {
		return nil, err
	}
	var cur *gmproto.Cursor
	if cursor != "" {
		ts, id, ok := strings.Cut(cursor, ":")
		n, err := strconv.ParseInt(ts, 10, 64)
		if !ok || err != nil {
			return nil, errors.New("bad page marker")
		}
		cur = &gmproto.Cursor{LastItemID: id, LastItemTimestamp: n}
	}
	resp, err := g.cli.FetchMessages(ctx, chatID, 40, cur)
	if err != nil {
		return nil, friendly(err)
	}
	page := &Page{Messages: []*Message{}}
	for _, x := range resp.GetMessages() {
		if cur != nil && x.GetTimestamp()/1000 >= cur.LastItemTimestamp {
			continue
		}
		if m := g.toMessage(conv, x); m != nil && !m.Deleted {
			page.Messages = append(page.Messages, m)
		}
	}
	slices.SortStableFunc(page.Messages, func(a, b *Message) int { return int(a.Time - b.Time) })
	if c := resp.GetCursor(); c.GetLastItemID() != "" && len(page.Messages) > 0 {
		page.Cursor = fmt.Sprintf("%d:%s", c.GetLastItemTimestamp(), c.GetLastItemID())
	}
	return page, nil
}

func friendly(err error) error {
	if errors.Is(err, libgm.ErrPhoneNotResponding) || errors.Is(err, context.DeadlineExceeded) {
		return errors.New("your phone's Google Messages app isn't responding")
	}
	return err
}

func (g *Google) Send(ctx context.Context, out Outgoing) error {
	conv, err := g.conv(out.ChatID)
	if err != nil {
		return err
	}
	outgoing := conv.GetDefaultOutgoingID()
	if out.SIMID != "" && conv.GetType() != gmproto.ConversationType_RCS {
		outgoing = out.SIMID
	}
	req := &gmproto.SendMessageRequest{
		ConversationID: out.ChatID,
		MessagePayload: &gmproto.MessagePayload{TmpID: out.TmpID, TmpID2: out.TmpID, ConversationID: out.ChatID, ParticipantID: outgoing},
		SIMPayload:     g.sim(outgoing),
		TmpID:          out.TmpID,
	}
	if out.ReplyTo != "" && conv.GetType() == gmproto.ConversationType_RCS {
		req.Reply = &gmproto.ReplyPayload{MessageID: out.ReplyTo}
	}
	if out.File != nil {
		mc, err := g.cli.UploadMedia(ctx, out.File, out.Name, out.Mime)
		if err != nil {
			return fmt.Errorf("couldn't upload the file: %w", friendly(err))
		}
		req.MessagePayload.MessageInfo = append(req.MessagePayload.MessageInfo, &gmproto.MessageInfo{Data: &gmproto.MessageInfo_MediaContent{MediaContent: mc}})
	}
	if out.Text != "" {
		text := &gmproto.MessageContent{Content: out.Text}
		if out.File == nil {
			req.MessagePayload.MessagePayloadContent = &gmproto.MessagePayloadContent{MessageContent: text}
		}
		req.MessagePayload.MessageInfo = append(req.MessagePayload.MessageInfo, &gmproto.MessageInfo{Data: &gmproto.MessageInfo_MessageContent{MessageContent: text}})
	}
	resp, err := g.cli.SendMessage(ctx, req)
	if err != nil {
		return friendly(err)
	}
	switch resp.GetStatus() {
	case gmproto.SendMessageResponse_SUCCESS:
		return nil
	case gmproto.SendMessageResponse_FAILURE_4:
		return errors.New("Google Messages isn't your default SMS app")
	}
	return errors.New("your phone didn't accept the message")
}

func (g *Google) MarkRead(ctx context.Context, chatID, messageID string) error {
	return friendly(g.cli.MarkRead(ctx, chatID, messageID))
}

func (g *Google) React(ctx context.Context, chatID, messageID, emoji string, remove bool) error {
	conv, err := g.conv(chatID)
	if err != nil {
		return err
	}
	action := gmproto.SendReactionRequest_ADD
	if remove {
		action = gmproto.SendReactionRequest_REMOVE
	}
	resp, err := g.cli.SendReaction(ctx, &gmproto.SendReactionRequest{MessageID: messageID, ReactionData: gmproto.MakeReactionData(emoji), Action: action, SIMPayload: g.sim(conv.GetDefaultOutgoingID())})
	if err != nil {
		return friendly(err)
	} else if !resp.GetSuccess() {
		return errors.New("your phone didn't accept the reaction")
	}
	return nil
}

var dialable = regexp.MustCompile(`^\+?[0-9]{3,15}$`)

func cleanNumber(s string) (string, error) {
	s = strings.NewReplacer(" ", "", "-", "", "(", "", ")", "", ".", "", "\u00a0", "").Replace(s)
	if !dialable.MatchString(s) {
		return "", errors.New("that doesn't look like a phone number")
	}
	return s, nil
}

func (g *Google) NewChat(ctx context.Context, numbers []string, name string) (string, error) {
	req := &gmproto.GetOrCreateConversationRequest{}
	for _, n := range numbers {
		req.Numbers = append(req.Numbers, &gmproto.ContactNumber{MysteriousInt: 2, Number: n, Number2: n})
	}
	if name != "" && len(numbers) > 1 {
		req.RCSGroupName = &name
	}
	resp, err := g.cli.GetOrCreateConversation(ctx, req)
	if err == nil && resp.GetStatus() == gmproto.GetOrCreateConversationResponse_CREATE_RCS {
		yes := true
		req.RCSGroupName, req.CreateRCSGroup = &name, &yes
		resp, err = g.cli.GetOrCreateConversation(ctx, req)
	}
	if err != nil {
		return "", friendly(err)
	}
	c := resp.GetConversation()
	if c.GetConversationID() == "" {
		return "", errors.New("your phone couldn't start that chat")
	}
	g.addConversations([]*gmproto.Conversation{c}, false)
	return c.GetConversationID(), nil
}

func (g *Google) Contacts(ctx context.Context) ([]Contact, error) {
	resp, err := g.cli.ListContacts(ctx, "")
	if err != nil {
		return nil, friendly(err)
	}
	out := []Contact{}
	for _, c := range resp.GetContacts() {
		number := firstOf(c.GetNumber().GetNumber(), c.GetNumber().GetNumber2())
		if number != "" {
			out = append(out, Contact{firstOf(c.GetName(), number), number})
		}
	}
	return out, nil
}

func (g *Google) OpenMedia(ctx context.Context, id string) (io.ReadCloser, string, error) {
	g.mu.Lock()
	mc := g.media[id]
	g.mu.Unlock()
	if mc == nil {
		return nil, "", errNotFound
	}
	key := mc.GetDecryptionKey()
	if id != mc.GetMediaID() {
		key = mc.GetThumbnailDecryptionKey()
	}
	r, _, err := g.cli.DownloadMedia(ctx, id, key)
	if err != nil {
		return nil, "", friendly(err)
	}
	return r, firstOf(mc.GetMimeType(), libgm.FormatToMediaType[mc.GetFormat()].Format), nil
}

func (g *Google) Avatar(ctx context.Context, personID string) ([]byte, error) {
	g.mu.Lock()
	pic, known := g.faces[personID]
	g.mu.Unlock()
	if !known {
		resp, err := g.cli.GetParticipantThumbnail(ctx, personID)
		if err != nil {
			return nil, friendly(err)
		}
		for _, t := range resp.GetThumbnail() {
			if t.GetIdentifier() == personID {
				pic = t.GetData().GetImageBuffer()
			}
		}
		g.mu.Lock()
		g.faces[personID] = pic
		g.mu.Unlock()
	}
	if len(pic) == 0 {
		return nil, errNotFound
	}
	return pic, nil
}

// Wake is called when the app comes to the front or the network changes.
func (g *Google) Wake(ctx context.Context) {
	g.mu.Lock()
	run := g.ctx
	g.mu.Unlock()
	go func() {
		if err := g.cli.SetActiveSession(run); err != nil {
			g.log.Debug().Err(err).Msg("Wake failed")
			return
		}
		g.sync(run)
	}()
}

func (g *Google) Unpair(ctx context.Context) error {
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	return g.cli.Unpair(ctx)
}
