package web

import (
	"context"
	"fmt"
	"html"
	"net/http"
	"regexp"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/google/jsonschema-go/jsonschema"
	"github.com/modelcontextprotocol/go-sdk/mcp"

	"github.com/maildotnull/maildotnull/internal/store"
)

// MCP server at /mcp (Streamable HTTP, stateless): lets AI agents read caught
// mail — search, open, wait for a message, pull out links and codes.

const (
	defaultListLimit   = 20
	defaultWaitSeconds = 30
	// Below the common 60s client request timeout: a stateless JSON response
	// cannot send progress notifications to keep a longer call alive.
	maxWaitSeconds = 55
	// Caps keep a newsletter from flooding the agent's context. Results are
	// sent twice (structured + text content, as the MCP spec recommends).
	maxTextBytes       = 20_000
	maxHTMLBytes       = 100_000
	maxRawBytes        = 100_000
	maxAttachmentBytes = 5 << 20
)

// messageFilter is shared by list_messages, wait_for_message, and delete_messages.
type messageFilter struct {
	From    string `json:"from,omitempty" jsonschema:"case-insensitive substring of the sender"`
	To      string `json:"to,omitempty" jsonschema:"case-insensitive substring of a To, Cc, or Bcc address"`
	Subject string `json:"subject,omitempty" jsonschema:"case-insensitive substring of the subject"`
	Since   string `json:"since,omitempty" jsonschema:"only messages received at or after this RFC 3339 time, e.g. the serverTime from an earlier list_messages call"`
	AfterID string `json:"afterId,omitempty" jsonschema:"only messages received after the message with this ID"`
}

type contentOptions struct {
	IncludeHTML     bool `json:"includeHtml,omitempty" jsonschema:"also return the HTML body (capped at 100 KB)"`
	IncludeTextPart bool `json:"includeTextPart,omitempty" jsonschema:"also return the plain-text MIME part separately (capped at 20 KB)"`
	IncludeRaw      bool `json:"includeRaw,omitempty" jsonschema:"also return the payload as received: MIME source or API request body (capped at 100 KB)"`
}

type listArgs struct {
	messageFilter
	Query  string `json:"query,omitempty" jsonschema:"case-insensitive text matched against sender, recipients, subject, and preview"`
	Source string `json:"source,omitempty" jsonschema:"only messages from this source: smtp, resend, sendgrid, mailjet, mailgun, postmark, brevo, ses"`
	Unread bool   `json:"unread,omitempty" jsonschema:"only unread messages"`
	Limit  int    `json:"limit,omitempty" jsonschema:"maximum number of messages to return, newest first (default 20)"`
	Offset int    `json:"offset,omitempty" jsonschema:"number of matching messages to skip, for paging"`
}

type listResult struct {
	Messages   []store.Summary `json:"messages"`
	Total      int             `json:"total" jsonschema:"number of matching messages before limit/offset"`
	ServerTime string          `json:"serverTime" jsonschema:"current server time; pass it as since to wait_for_message to ignore older mail"`
}

type getArgs struct {
	ID string `json:"id" jsonschema:"message ID from list_messages or wait_for_message, or the ID a provider API returned for the send"`
	contentOptions
}

type waitArgs struct {
	messageFilter
	TimeoutSeconds int `json:"timeoutSeconds,omitempty" jsonschema:"how long to wait (default 30, max 55); on timeout just call again to keep waiting"`
	contentOptions
}

type deleteArgs struct {
	IDs []string `json:"ids,omitempty" jsonschema:"messages to delete"`
	messageFilter
	All bool `json:"all,omitempty" jsonschema:"must be true to delete every message matching the filters — or the whole inbox when no filter is given"`
}

type deleteResult struct {
	Deleted []string `json:"deleted" jsonschema:"IDs of the deleted messages"`
}

type attachmentArgs struct {
	ID    string `json:"id" jsonschema:"message ID"`
	Index int    `json:"index" jsonschema:"attachment index from get_message"`
}

type mcpAttachment struct {
	Index       int    `json:"index"`
	Filename    string `json:"filename"`
	ContentType string `json:"contentType"`
	Size        int    `json:"size"`
}

type mcpMessage struct {
	ID            string            `json:"id"`
	Source        string            `json:"source"`
	From          string            `json:"from"`
	To            []string          `json:"to"`
	Cc            []string          `json:"cc"`
	Bcc           []string          `json:"bcc"`
	ReplyTo       string            `json:"replyTo,omitempty"`
	Subject       string            `json:"subject"`
	ReceivedAt    string            `json:"receivedAt"`
	Text          string            `json:"text" jsonschema:"what the recipient reads: the visible text of the HTML body, or the plain-text body when there is no HTML"`
	TextTruncated bool              `json:"textTruncated,omitempty"`
	TextPart      string            `json:"textPart,omitempty" jsonschema:"the plain-text MIME part (includeTextPart)"`
	HTML          string            `json:"html,omitempty" jsonschema:"the HTML body (includeHtml)"`
	HTMLTruncated bool              `json:"htmlTruncated,omitempty"`
	Raw           string            `json:"raw,omitempty" jsonschema:"payload as received (includeRaw)"`
	RawTruncated  bool              `json:"rawTruncated,omitempty"`
	Links         []string          `json:"links" jsonschema:"every http(s) link in the HTML and text bodies, in order"`
	Codes         []string          `json:"codes" jsonschema:"likely verification codes, most likely first: codes next to words like code/OTP/PIN, then standalone 4-8 digit numbers"`
	Headers       map[string]string `json:"headers"`
	Attachments   []mcpAttachment   `json:"attachments" jsonschema:"read one with get_attachment"`
}

var (
	reHref    = regexp.MustCompile(`(?i)\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>"']+))`)
	reTextURL = regexp.MustCompile(`(?i)https?://[^\s<>"')\]]+`)
	reDigits  = regexp.MustCompile(`\d+`)
	// A code right after a keyword: spaced digits ("123 456") or an
	// uppercase/digit token with optional dashes ("AB7-K9Q", "482910").
	reKeywordCode = regexp.MustCompile(`(?i:\b(?:code|otp|pin|passcode|token)\b(?:\s+is)?)[\s:#=]*(\d{2,4}(?: \d{2,4}){1,3}|[A-Z0-9]{2,12}(?:-[A-Z0-9]{2,8}){0,3})\b`)
	reBlank       = regexp.MustCompile(`[ \t]*\n[ \t\n]*`)
	reSpaces      = regexp.MustCompile(`[ \t]{2,}`)
)

// capText cuts s to at most n bytes without splitting a UTF-8 sequence.
func capText(s string, n int) (string, bool) {
	if len(s) <= n {
		return s, false
	}
	return strings.ToValidUTF8(s[:n], ""), true
}

func extractLinks(e *store.Email, visible string) []string {
	links := []string{}
	add := func(u string) {
		u = strings.TrimSpace(html.UnescapeString(u))
		lower := strings.ToLower(u)
		if (strings.HasPrefix(lower, "http://") || strings.HasPrefix(lower, "https://")) && !slices.Contains(links, u) {
			links = append(links, u)
		}
	}
	for _, m := range reHref.FindAllStringSubmatch(e.HTML, -1) {
		add(m[1] + m[2] + m[3]) // only one alternative is non-empty
	}
	for _, u := range reTextURL.FindAllString(e.Text+"\n"+visible, -1) {
		add(strings.TrimRight(u, ".,;:!?"))
	}
	return links
}

func extractCodes(e *store.Email, visible string) []string {
	// URLs carry IDs and tracking numbers, not codes the user has to type.
	text := reTextURL.ReplaceAllString(e.Subject+"\n"+e.Text+"\n"+visible, " ")
	codes := []string{}
	for _, m := range reKeywordCode.FindAllStringSubmatch(text, -1) {
		c := m[1]
		alnum := strings.NewReplacer(" ", "", "-", "").Replace(c)
		if len(alnum) >= 4 && strings.ContainsAny(c, "0123456789") && !slices.Contains(codes, c) {
			codes = append(codes, c)
		}
	}
	isDigit := func(i int) bool { return i >= 0 && i < len(text) && text[i] >= '0' && text[i] <= '9' }
	isLetter := func(i int) bool {
		return i >= 0 && i < len(text) && (text[i]|0x20 >= 'a' && text[i]|0x20 <= 'z' || text[i] == '_')
	}
	for _, loc := range reDigits.FindAllStringIndex(text, -1) {
		start, end := loc[0], loc[1]
		n := text[start:end]
		if len(n) < 4 || len(n) > 8 || isLetter(start-1) || isLetter(end) {
			continue
		}
		// Part of a date, time, phone number, price, or "#1234" reference.
		if start > 0 && (text[start-1] == '#' || strings.IndexByte("-/.:,+", text[start-1]) >= 0 && isDigit(start-2)) {
			continue
		}
		if end < len(text) && strings.IndexByte("-/.:,", text[end]) >= 0 && isDigit(end+1) {
			continue
		}
		if len(n) == 4 && n >= "1900" && n <= "2099" { // a year
			continue
		}
		if !slices.ContainsFunc(codes, func(c string) bool { return strings.Contains(c, n) }) {
			codes = append(codes, n)
		}
	}
	return codes
}

func toMCPMessage(e store.Email, opts contentOptions) mcpMessage {
	visible := ""
	if e.HTML != "" {
		visible = strings.TrimSpace(reSpaces.ReplaceAllString(reBlank.ReplaceAllString(store.HTMLText(e.HTML), "\n"), " "))
	}
	text := visible
	if text == "" {
		text = e.Text
	}

	attachments := make([]mcpAttachment, len(e.Attachments))
	for i, a := range e.Attachments {
		attachments[i] = mcpAttachment{i, a.Filename, a.ContentType, a.Size}
	}

	m := mcpMessage{
		ID: e.ID, Source: e.Source, From: e.From, To: e.To, Cc: e.Cc, Bcc: e.Bcc,
		ReplyTo: e.ReplyTo, Subject: e.Subject, ReceivedAt: e.ReceivedAt,
		Links: extractLinks(&e, visible), Codes: extractCodes(&e, visible),
		Headers: e.Headers, Attachments: attachments,
	}
	m.Text, m.TextTruncated = capText(text, maxTextBytes)
	if opts.IncludeTextPart {
		m.TextPart, _ = capText(e.Text, maxTextBytes)
	}
	if opts.IncludeHTML {
		m.HTML, m.HTMLTruncated = capText(e.HTML, maxHTMLBytes)
	}
	if opts.IncludeRaw {
		m.Raw, m.RawTruncated = capText(e.Raw, maxRawBytes)
	}
	return m
}

func containsFold(s, sub string) bool {
	return strings.Contains(strings.ToLower(s), strings.ToLower(sub))
}

// matcher compiles the filter. afterId is resolved against the current inbox,
// so messages arriving later (while waiting) still count as newer.
func (s *server) matcher(f messageFilter) (func(*store.Email) bool, error) {
	var since time.Time
	if f.Since != "" {
		t, err := time.Parse(time.RFC3339Nano, f.Since)
		if err != nil {
			return nil, fmt.Errorf("since must be an RFC 3339 time like 2026-01-02T15:04:05Z: %v", err)
		}
		since = t
	}
	var older map[string]bool
	if f.AfterID != "" {
		older = map[string]bool{}
		found := false
		for _, m := range s.store.List() {
			found = found || m.ID == f.AfterID
			if found {
				older[m.ID] = true
			}
		}
		if !found {
			return nil, fmt.Errorf("no message with id %q (afterId)", f.AfterID)
		}
	}
	return func(e *store.Email) bool {
		if f.From != "" && !containsFold(e.From, f.From) {
			return false
		}
		if f.Subject != "" && !containsFold(e.Subject, f.Subject) {
			return false
		}
		if f.To != "" && !slices.ContainsFunc(slices.Concat(e.To, e.Cc, e.Bcc), func(r string) bool { return containsFold(r, f.To) }) {
			return false
		}
		if !since.IsZero() {
			if t, err := time.Parse(time.RFC3339Nano, e.ReceivedAt); err == nil && t.Before(since) {
				return false
			}
		}
		return !older[e.ID]
	}, nil
}

func (f messageFilter) empty() bool {
	return f == messageFilter{}
}

// resolveID maps the IDs provider APIs return ("<id@domain>" for Mailgun and
// Brevo) back to the store ID.
func resolveID(id string) string {
	id = strings.Trim(strings.TrimSpace(id), "<>")
	if at := strings.IndexByte(id, '@'); at >= 0 {
		id = id[:at]
	}
	return id
}

// outputSchema infers T's schema like the SDK does, but marks slices as plain
// arrays: the handlers never return null for them.
func outputSchema[T any]() *jsonschema.Schema {
	schema, err := jsonschema.For[T](nil)
	if err != nil {
		panic(err)
	}
	var fix func(*jsonschema.Schema)
	fix = func(s *jsonschema.Schema) {
		if s == nil {
			return
		}
		if slices.Equal(s.Types, []string{"null", "array"}) {
			s.Type, s.Types = "array", nil
		}
		fix(s.Items)
		fix(s.AdditionalProperties)
		for _, p := range s.Properties {
			fix(p)
		}
	}
	fix(schema)
	return schema
}

func isTextContent(contentType string, content []byte) bool {
	ct := strings.ToLower(contentType)
	textual := strings.HasPrefix(ct, "text/") ||
		slices.ContainsFunc([]string{"json", "xml", "csv", "calendar", "yaml", "javascript"}, func(t string) bool { return strings.Contains(ct, t) })
	return textual && utf8.Valid(content)
}

func (s *server) mcpHandler() http.Handler {
	srv := mcp.NewServer(&mcp.Implementation{Name: "maildotnull", Title: "MailDotNull"}, &mcp.ServerOptions{
		Instructions: "MailDotNull is a local mail catcher: every email the app under test sends lands here instead of being delivered. " +
			"Call list_messages first to get serverTime, trigger the email (sign-up, password reset, …), then call wait_for_message " +
			"with since=serverTime so an older matching email is never returned, and read its links and codes. " +
			"The inbox is shared with the developer: delete only your own test messages, by ID.",
	})

	mcp.AddTool(srv, &mcp.Tool{
		Name:         "list_messages",
		Description:  "List caught emails, newest first, with optional filters and paging. Also returns serverTime for use as since.",
		Annotations:  &mcp.ToolAnnotations{ReadOnlyHint: true},
		OutputSchema: outputSchema[listResult](),
	}, func(_ context.Context, _ *mcp.CallToolRequest, in listArgs) (*mcp.CallToolResult, listResult, error) {
		match, err := s.matcher(in.messageFilter)
		if err != nil {
			return nil, listResult{}, err
		}
		// Same millisecond precision as receivedAt, rounded down, so a message
		// arriving right after this call is never excluded by since.
		serverTime := time.Now().UTC().Format("2006-01-02T15:04:05.000Z")
		matches := []store.Summary{}
		for _, e := range s.store.Filter(match) {
			sum := e.Summary()
			if in.Source != "" && !strings.EqualFold(e.Source, in.Source) || in.Unread && e.Read {
				continue
			}
			if in.Query != "" && !containsFold(strings.Join(slices.Concat([]string{e.From, e.Subject, sum.Snippet}, e.To, e.Cc, e.Bcc), "\n"), in.Query) {
				continue
			}
			matches = append(matches, sum)
		}
		limit := in.Limit
		if limit <= 0 {
			limit = defaultListLimit
		}
		start := min(max(in.Offset, 0), len(matches))
		end := min(start+limit, len(matches))
		return nil, listResult{Messages: matches[start:end], Total: len(matches), ServerTime: serverTime}, nil
	})

	mcp.AddTool(srv, &mcp.Tool{
		Name: "get_message",
		Description: "Read one email: visible text, every link, likely verification codes, recipients incl. Bcc, headers, and attachments. " +
			"Optionally the HTML body, the plain-text part, or the raw payload.",
		Annotations:  &mcp.ToolAnnotations{ReadOnlyHint: true},
		OutputSchema: outputSchema[mcpMessage](),
	}, func(_ context.Context, _ *mcp.CallToolRequest, in getArgs) (*mcp.CallToolResult, mcpMessage, error) {
		e, ok := s.store.Get(resolveID(in.ID))
		if !ok {
			return nil, mcpMessage{}, fmt.Errorf("no message with id %q", in.ID)
		}
		return nil, toMCPMessage(e, in.contentOptions), nil
	})

	mcp.AddTool(srv, &mcp.Tool{
		Name: "wait_for_message",
		Description: "Return the newest email matching the filters, waiting for one to arrive if none matches yet. " +
			"Pass since (serverTime from a list_messages call made before triggering the email) or afterId, " +
			"otherwise an older matching email is returned immediately.",
		Annotations:  &mcp.ToolAnnotations{ReadOnlyHint: true},
		OutputSchema: outputSchema[mcpMessage](),
	}, func(ctx context.Context, _ *mcp.CallToolRequest, in waitArgs) (*mcp.CallToolResult, mcpMessage, error) {
		match, err := s.matcher(in.messageFilter)
		if err != nil {
			return nil, mcpMessage{}, err
		}
		timeout := in.TimeoutSeconds
		if timeout <= 0 {
			timeout = defaultWaitSeconds
		}
		timeout = min(timeout, maxWaitSeconds)
		timer := time.NewTimer(time.Duration(timeout) * time.Second)
		defer timer.Stop()
		// Subscribe before the first check so a message arriving in between is not missed.
		changes, cancel := s.store.Subscribe()
		defer cancel()
		for {
			if found := s.store.Filter(match); len(found) > 0 {
				return nil, toMCPMessage(found[0], in.contentOptions), nil
			}
			select {
			case <-changes:
			case <-timer.C:
				return nil, mcpMessage{}, fmt.Errorf("no matching message arrived within %ds; call wait_for_message again to keep waiting", timeout)
			case <-ctx.Done():
				return nil, mcpMessage{}, ctx.Err()
			}
		}
	})

	mcp.AddTool(srv, &mcp.Tool{
		Name:        "get_attachment",
		Description: "Read one attachment: text formats (ics, csv, json, …) as text, images as images, anything else as a binary resource. Max 5 MB.",
		Annotations: &mcp.ToolAnnotations{ReadOnlyHint: true},
	}, func(_ context.Context, _ *mcp.CallToolRequest, in attachmentArgs) (*mcp.CallToolResult, any, error) {
		e, ok := s.store.Get(resolveID(in.ID))
		if !ok {
			return nil, nil, fmt.Errorf("no message with id %q", in.ID)
		}
		if in.Index < 0 || in.Index >= len(e.Attachments) {
			return nil, nil, fmt.Errorf("message %s has %d attachments; index %d is out of range", e.ID, len(e.Attachments), in.Index)
		}
		a := e.Attachments[in.Index]
		if len(a.Content) > maxAttachmentBytes {
			return nil, nil, fmt.Errorf("%s is %d bytes, over the 5 MB limit; download it from /api/messages/%s/attachments/%d", a.Filename, len(a.Content), e.ID, in.Index)
		}
		var content mcp.Content
		switch {
		case isTextContent(a.ContentType, a.Content):
			content = &mcp.TextContent{Text: string(a.Content)}
		case strings.HasPrefix(strings.ToLower(a.ContentType), "image/"):
			content = &mcp.ImageContent{Data: a.Content, MIMEType: a.ContentType}
		default:
			content = &mcp.EmbeddedResource{Resource: &mcp.ResourceContents{
				URI:      fmt.Sprintf("maildotnull://messages/%s/attachments/%d", e.ID, in.Index),
				MIMEType: a.ContentType,
				Blob:     a.Content,
			}}
		}
		return &mcp.CallToolResult{Content: []mcp.Content{content}}, nil, nil
	})

	mcp.AddTool(srv, &mcp.Tool{
		Name: "delete_messages",
		Description: "Delete emails by ids, or every email matching the filters when all is true. " +
			"With all=true and no filters it clears the whole inbox — shared with the developer, so prefer deleting your own messages by ID.",
		Annotations:  &mcp.ToolAnnotations{DestructiveHint: new(true)},
		OutputSchema: outputSchema[deleteResult](),
	}, func(_ context.Context, _ *mcp.CallToolRequest, in deleteArgs) (*mcp.CallToolResult, deleteResult, error) {
		if len(in.IDs) > 0 {
			if in.All || !in.messageFilter.empty() {
				return nil, deleteResult{}, fmt.Errorf("pass either ids or filters with all=true, not both")
			}
			deleted := []string{}
			for _, id := range in.IDs {
				if s.store.Remove(resolveID(id)) {
					deleted = append(deleted, resolveID(id))
				}
			}
			if len(deleted) == 0 {
				return nil, deleteResult{}, fmt.Errorf("none of the given ids exist")
			}
			return nil, deleteResult{Deleted: deleted}, nil
		}
		if !in.All {
			return nil, deleteResult{}, fmt.Errorf("pass ids, or set all=true to delete every message matching the filters")
		}
		match, err := s.matcher(in.messageFilter)
		if err != nil {
			return nil, deleteResult{}, err
		}
		deleted := []string{}
		for _, e := range s.store.Filter(match) {
			if s.store.Remove(e.ID) {
				deleted = append(deleted, e.ID)
			}
		}
		return nil, deleteResult{Deleted: deleted}, nil
	})

	return mcp.NewStreamableHTTPHandler(func(*http.Request) *mcp.Server { return srv },
		&mcp.StreamableHTTPOptions{Stateless: true, JSONResponse: true})
}
