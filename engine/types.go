package main

import (
	"context"
	"errors"
	"io"
)

// Person is someone in a chat other than you.
type Person struct {
	ID     string `json:"id"`
	Name   string `json:"name"`
	Number string `json:"number"`
}

// SIM is one of the phone's SIM cards.
type SIM struct {
	ID      string `json:"id"`
	Slot    int    `json:"slot"`
	Carrier string `json:"carrier"`
	Number  string `json:"number"`
	RCS     bool   `json:"rcs"`
}

type Chat struct {
	ID            string   `json:"id"`
	Name          string   `json:"name"`
	Group         bool     `json:"group"`
	Protocol      string   `json:"protocol"` // "sms" or "rcs"
	Category      Category `json:"category"`
	Address       string   `json:"address"` // sender header or number, 1:1 chats only
	SIMID         string   `json:"simId"`
	Preview       string   `json:"preview"`
	PreviewFromMe bool     `json:"previewFromMe"`
	Time          int64    `json:"time"` // unix ms
	Unread        bool     `json:"unread"`
	Pinned        bool     `json:"pinned"`
	ReadOnly      bool     `json:"readOnly"`
	Muted         bool     `json:"muted"`
	People        []Person `json:"people"`
	LastMessageID string   `json:"lastMessageId"`
}

type Media struct {
	ID     string `json:"id"`
	Mime   string `json:"mime"`
	Name   string `json:"name"`
	Size   int64  `json:"size"`
	Width  int64  `json:"width"`
	Height int64  `json:"height"`
}

type Reaction struct {
	Emoji string   `json:"emoji"`
	Names []string `json:"names"`
	Mine  bool     `json:"mine"`
}

type Link struct {
	URL   string `json:"url"`
	Title string `json:"title"`
	Text  string `json:"text"`
}

type Message struct {
	ID         string     `json:"id"`
	ChatID     string     `json:"chatId"`
	Time       int64      `json:"time"` // unix ms
	FromMe     bool       `json:"fromMe"`
	Sender     string     `json:"sender"`
	Text       string     `json:"text"`
	Status     string     `json:"status"` // sending sent delivered read failed received downloading
	StatusNote string     `json:"statusNote,omitempty"`
	Media      []Media    `json:"media"`
	Reactions  []Reaction `json:"reactions"`
	ReplyTo    string     `json:"replyTo,omitempty"`
	Link       *Link      `json:"link,omitempty"`
	System     bool       `json:"system"`
	Deleted    bool       `json:"deleted,omitempty"`
	Protocol   string     `json:"protocol"`
	TmpID      string     `json:"tmpId,omitempty"`
	SIMID      string     `json:"simId,omitempty"` // your messages only: the SIM they went out on
}

type Page struct {
	Messages []*Message `json:"messages"` // oldest first
	Cursor   string     `json:"cursor"`   // empty when there is nothing older
}

type Outgoing struct {
	ChatID  string
	Text    string
	ReplyTo string
	TmpID   string
	SIMID   string // empty = the chat's own SIM
	File    []byte
	Name    string
	Mime    string
}

type Contact struct {
	Name   string `json:"name"`
	Number string `json:"number"`
}

// Status of the connection, shown at the top of the inbox.
type Status struct {
	Code string `json:"code"` // signed_out pairing connecting connected phone_offline offline inactive expired error
	Note string `json:"note"`
}

// Backend is implemented by the mock account and by the real Google Messages connection.
type Backend interface {
	Start(ctx context.Context)
	Stop()
	Account() string
	Messages(ctx context.Context, chatID, cursor string) (*Page, error)
	Send(ctx context.Context, out Outgoing) error
	MarkRead(ctx context.Context, chatID, messageID string) error
	React(ctx context.Context, chatID, messageID, emoji string, remove bool) error
	NewChat(ctx context.Context, numbers []string, name string) (string, error)
	Contacts(ctx context.Context) ([]Contact, error)
	OpenMedia(ctx context.Context, id string) (io.ReadCloser, string, error)
	Avatar(ctx context.Context, personID string) ([]byte, error) // errNotFound when there is no picture
	Wake(ctx context.Context)
	Unpair(ctx context.Context) error
}

// Sink receives everything a backend learns.
type Sink interface {
	SetChats(chats []*Chat, full bool)
	SetSIMs(sims []SIM)
	SetStatus(code, note string)
	GotMessage(m *Message, live bool)
	SessionChanged()
	SessionEnded(note string)
}

var errNotFound = errors.New("not found")
