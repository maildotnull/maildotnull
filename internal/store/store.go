// Package store holds the singleton in-memory mailbox. Nothing is persisted;
// a restart clearing the inbox is a feature.
package store

import (
	"html"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
)

// Oldest messages are dropped beyond these caps. The message cap is
// configurable (New); maxBytes bounds body/attachment memory, not exact RSS.
const (
	DefaultMaxMessages = 1000
	maxBytes           = 200 << 20
)

// Attachment content is stored decoded; encoding/json marshals []byte as
// base64, so the wire shape the SPA sees is unchanged.
type Attachment struct {
	Filename    string `json:"filename"`
	ContentType string `json:"contentType"`
	Size        int    `json:"size"`
	Content     []byte `json:"content"`
}

// Email is the full stored message. JSON tags match the TypeScript StoredEmail
// shape the SPA consumes — do not rename fields without updating the client.
type Email struct {
	ID          string            `json:"id"`
	Source      string            `json:"source"`
	From        string            `json:"from"`
	To          []string          `json:"to"`
	Cc          []string          `json:"cc"`
	Bcc         []string          `json:"bcc"`
	ReplyTo     string            `json:"replyTo,omitempty"`
	Subject     string            `json:"subject"`
	Text        string            `json:"text,omitempty"`
	HTML        string            `json:"html,omitempty"`
	Headers     map[string]string `json:"headers"`
	Attachments []Attachment      `json:"attachments"`
	// Payload as received: MIME for SMTP/SES raw sends, request body for HTTP APIs.
	Raw        string `json:"raw,omitempty"`
	ReceivedAt string `json:"receivedAt"`
	Read       bool   `json:"read"`
	// Computed once in Add; List would otherwise re-run the regexes per fetch.
	snippet string
	// Approximate body/attachment bytes, for the maxBytes eviction budget.
	size int
}

// Summary is the listing shape sent to the UI (no bodies/attachments).
type Summary struct {
	ID             string   `json:"id"`
	Source         string   `json:"source"`
	From           string   `json:"from"`
	To             []string `json:"to"`
	Subject        string   `json:"subject"`
	ReceivedAt     string   `json:"receivedAt"`
	Read           bool     `json:"read"`
	HasAttachments bool     `json:"hasAttachments"`
	Snippet        string   `json:"snippet"`
}

// Store is the in-memory mailbox with change notification for the SSE stream.
type Store struct {
	mu          sync.Mutex
	emails      []*Email
	bytes       int // sum of emails[i].size
	maxMessages int
	subs        map[chan struct{}]struct{}
}

func New(maxMessages int) *Store {
	return &Store{maxMessages: maxMessages, subs: make(map[chan struct{}]struct{})}
}

// Subscribe returns a channel that receives a signal on every mailbox change.
// Call the returned cancel func when done.
func (s *Store) Subscribe() (<-chan struct{}, func()) {
	ch := make(chan struct{}, 1)
	s.mu.Lock()
	s.subs[ch] = struct{}{}
	s.mu.Unlock()
	return ch, func() {
		s.mu.Lock()
		delete(s.subs, ch)
		s.mu.Unlock()
	}
}

// notify must be called with s.mu held.
func (s *Store) notify() {
	for ch := range s.subs {
		select {
		case ch <- struct{}{}:
		default: // subscriber already has a pending signal
		}
	}
}

// Notify wakes all SSE subscribers without a mailbox change (e.g. when the
// error-testing state changes and open UIs should refresh).
func (s *Store) Notify() {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.notify()
}

func nowISO() string {
	return time.Now().UTC().Format("2006-01-02T15:04:05.000Z")
}

// Add stores a message (ID/receivedAt/read are assigned here) and returns it.
// Nil slices/maps are normalized so the JSON API always emits [] and {}.
func (s *Store) Add(email Email) Email {
	email.ID = uuid.NewString()
	email.ReceivedAt = nowISO()
	email.Read = false
	if email.To == nil {
		email.To = []string{}
	}
	if email.Cc == nil {
		email.Cc = []string{}
	}
	if email.Bcc == nil {
		email.Bcc = []string{}
	}
	if email.Headers == nil {
		email.Headers = map[string]string{}
	}
	if email.Attachments == nil {
		email.Attachments = []Attachment{}
	}
	email.snippet = snippet(&email)
	email.size = len(email.Text) + len(email.HTML) + len(email.Raw)
	for _, a := range email.Attachments {
		email.size += len(a.Content)
	}

	s.mu.Lock()
	defer s.mu.Unlock()
	s.emails = append([]*Email{&email}, s.emails...)
	s.bytes += email.size
	for len(s.emails) > 1 && (len(s.emails) > s.maxMessages || s.bytes > maxBytes) {
		last := len(s.emails) - 1
		s.bytes -= s.emails[last].size
		s.emails = s.emails[:last]
	}
	s.notify()
	return email
}

func (s *Store) List() []Summary {
	s.mu.Lock()
	defer s.mu.Unlock()
	summaries := make([]Summary, len(s.emails))
	for i, e := range s.emails {
		summaries[i] = e.Summary()
	}
	return summaries
}

// Summary returns the listing shape of the message.
func (e *Email) Summary() Summary {
	return Summary{
		ID:             e.ID,
		Source:         e.Source,
		From:           e.From,
		To:             e.To,
		Subject:        e.Subject,
		ReceivedAt:     e.ReceivedAt,
		Read:           e.Read,
		HasAttachments: len(e.Attachments) > 0,
		Snippet:        e.snippet,
	}
}

// Filter returns copies of the messages for which match is true, newest first.
func (s *Store) Filter(match func(*Email) bool) []Email {
	s.mu.Lock()
	defer s.mu.Unlock()
	var out []Email
	for _, e := range s.emails {
		if match(e) {
			out = append(out, *e)
		}
	}
	return out
}

// Get returns a copy of the message, or false if it does not exist.
func (s *Store) Get(id string) (Email, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, e := range s.emails {
		if e.ID == id {
			return *e, true
		}
	}
	return Email{}, false
}

func (s *Store) SetRead(id string, read bool) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, e := range s.emails {
		if e.ID == id {
			if e.Read != read {
				e.Read = read
				s.notify()
			}
			return true
		}
	}
	return false
}

func (s *Store) MarkAllRead() {
	s.mu.Lock()
	defer s.mu.Unlock()
	changed := false
	for _, e := range s.emails {
		if !e.Read {
			e.Read = true
			changed = true
		}
	}
	if changed {
		s.notify()
	}
}

func (s *Store) Remove(id string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	for i, e := range s.emails {
		if e.ID == id {
			s.bytes -= e.size
			s.emails = append(s.emails[:i], s.emails[i+1:]...)
			s.notify()
			return true
		}
	}
	return false
}

func (s *Store) Clear() {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.emails = nil
	s.bytes = 0
	s.notify()
}

// Go's RE2 has no backreferences, so the block regex matches any of the four
// closing tags instead of the exact opener — close enough for a 140-char snippet.
var (
	reBlocks   = regexp.MustCompile(`(?is)<(?:style|script|head|title)[^>]*>.*?</(?:style|script|head|title)\s*>`)
	reComments = regexp.MustCompile(`(?s)<!--.*?-->`)
	reTags     = regexp.MustCompile(`<[^>]*>`)
	reSpace    = regexp.MustCompile(`\s+`)
)

// HTMLText returns the visible text of an HTML body: style/script/head blocks
// and comments are dropped before tags are stripped. Whitespace is not collapsed.
func HTMLText(body string) string {
	text := reBlocks.ReplaceAllString(body, " ")
	text = reComments.ReplaceAllString(text, " ")
	text = reTags.ReplaceAllString(text, " ")
	// Decode every entity (&#8217;, &rsquo;, …); RE2's \s misses U+00A0, so
	// turn non-breaking spaces into plain ones.
	return strings.ReplaceAll(html.UnescapeString(text), "\u00a0", " ")
}

// snippet extracts visible text only: drop style/script/head blocks and
// comments before stripping tags. Mirrors the TS snippetSource logic.
func snippet(e *Email) string {
	source := e.Text
	if strings.TrimSpace(source) == "" {
		if e.HTML == "" {
			return ""
		}
		source = HTMLText(e.HTML)
	}
	source = strings.TrimSpace(reSpace.ReplaceAllString(source, " "))
	if len(source) > 140 {
		source = string([]rune(source)[:min(140, len([]rune(source)))])
	}
	return source
}
