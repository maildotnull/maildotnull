package web

import (
	"context"
	"fmt"
	"net/http"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/modelcontextprotocol/go-sdk/mcp"

	"github.com/maildotnull/maildotnull/internal/store"
)

// MCP server at /mcp (Streamable HTTP, stateless): lets AI agents read caught
// mail — search, open, wait for a message, pull out links and codes.

const (
	defaultListLimit   = 20
	defaultWaitSeconds = 30
	maxWaitSeconds     = 120
)

type listArgs struct {
	Query string `json:"query,omitempty" jsonschema:"case-insensitive text matched against sender, recipients, subject, and preview; empty lists everything"`
	Limit int    `json:"limit,omitempty" jsonschema:"maximum number of messages to return, newest first (default 20)"`
}

type listResult struct {
	Messages []store.Summary `json:"messages"`
	Total    int             `json:"total" jsonschema:"number of matching messages before the limit"`
}

type idArgs struct {
	ID          string `json:"id" jsonschema:"message ID from list_messages or wait_for_message"`
	IncludeHTML bool   `json:"includeHtml,omitempty" jsonschema:"also return the raw HTML body (can be large)"`
}

type waitArgs struct {
	To             string `json:"to,omitempty" jsonschema:"case-insensitive substring of a recipient address"`
	Subject        string `json:"subject,omitempty" jsonschema:"case-insensitive substring of the subject"`
	TimeoutSeconds int    `json:"timeoutSeconds,omitempty" jsonschema:"how long to wait (default 30, max 120)"`
}

type deleteArgs struct {
	ID string `json:"id,omitempty" jsonschema:"message to delete; omit to clear the whole inbox"`
}

type deleteResult struct {
	Deleted string `json:"deleted" jsonschema:"the deleted message ID, or 'all'"`
}

type mcpAttachment struct {
	Filename    string `json:"filename"`
	ContentType string `json:"contentType"`
	Size        int    `json:"size"`
}

type mcpMessage struct {
	ID          string            `json:"id"`
	Source      string            `json:"source"`
	From        string            `json:"from"`
	To          []string          `json:"to"`
	Cc          []string          `json:"cc"`
	Subject     string            `json:"subject"`
	ReceivedAt  string            `json:"receivedAt"`
	Text        string            `json:"text" jsonschema:"plain-text body, or the visible text of the HTML body when there is none"`
	HTML        string            `json:"html,omitempty"`
	Links       []string          `json:"links" jsonschema:"every http(s) link in the message, in order"`
	Codes       []string          `json:"codes" jsonschema:"4-8 digit numbers that may be verification codes"`
	Headers     map[string]string `json:"headers"`
	Attachments []mcpAttachment   `json:"attachments"`
}

var (
	reHref    = regexp.MustCompile(`(?i)href\s*=\s*["'](https?://[^"']+)["']`)
	reTextURL = regexp.MustCompile(`https?://[^\s<>"')\]]+`)
	reCode    = regexp.MustCompile(`\b\d{4,8}\b`)
	reBlank   = regexp.MustCompile(`[ \t]*\n[ \t\n]*`)
	reSpaces  = regexp.MustCompile(`[ \t]{2,}`)
)

func toMCPMessage(e store.Email, includeHTML bool) mcpMessage {
	text := e.Text
	if strings.TrimSpace(text) == "" && e.HTML != "" {
		text = reSpaces.ReplaceAllString(reBlank.ReplaceAllString(store.HTMLText(e.HTML), "\n"), " ")
		text = strings.TrimSpace(text)
	}

	links := []string{}
	add := func(u string) {
		u = strings.ReplaceAll(u, "&amp;", "&")
		if !slices.Contains(links, u) {
			links = append(links, u)
		}
	}
	for _, m := range reHref.FindAllStringSubmatch(e.HTML, -1) {
		add(m[1])
	}
	for _, u := range reTextURL.FindAllString(e.Text, -1) {
		add(strings.TrimRight(u, ".,;:!?"))
	}

	codes := []string{}
	for _, c := range reCode.FindAllString(e.Subject+"\n"+text, -1) {
		if !slices.Contains(codes, c) {
			codes = append(codes, c)
		}
	}

	attachments := make([]mcpAttachment, len(e.Attachments))
	for i, a := range e.Attachments {
		attachments[i] = mcpAttachment{a.Filename, a.ContentType, a.Size}
	}

	m := mcpMessage{
		ID: e.ID, Source: e.Source, From: e.From, To: e.To, Cc: e.Cc,
		Subject: e.Subject, ReceivedAt: e.ReceivedAt, Text: text,
		Links: links, Codes: codes, Headers: e.Headers, Attachments: attachments,
	}
	if includeHTML {
		m.HTML = e.HTML
	}
	return m
}

func containsFold(s, sub string) bool {
	return strings.Contains(strings.ToLower(s), strings.ToLower(sub))
}

// newestMatch returns the ID of the newest message matching the wait filters.
func newestMatch(st *store.Store, to, subject string) (string, bool) {
	for _, m := range st.List() {
		if subject != "" && !containsFold(m.Subject, subject) {
			continue
		}
		if to != "" && !slices.ContainsFunc(m.To, func(r string) bool { return containsFold(r, to) }) {
			continue
		}
		return m.ID, true
	}
	return "", false
}

func (s *server) mcpHandler() http.Handler {
	srv := mcp.NewServer(&mcp.Implementation{Name: "maildotnull", Title: "MailDotNull"}, &mcp.ServerOptions{
		Instructions: "MailDotNull is a local mail catcher: every email the app under test sends lands here instead of being delivered. " +
			"Use wait_for_message after triggering an email (sign-up, password reset, …), then read its links and codes.",
	})

	mcp.AddTool(srv, &mcp.Tool{
		Name:        "list_messages",
		Description: "List caught emails, newest first, optionally filtered by text.",
		Annotations: &mcp.ToolAnnotations{ReadOnlyHint: true},
	}, func(_ context.Context, _ *mcp.CallToolRequest, in listArgs) (*mcp.CallToolResult, listResult, error) {
		matches := []store.Summary{}
		for _, m := range s.store.List() {
			if in.Query == "" || containsFold(strings.Join(append([]string{m.From, m.Subject, m.Snippet}, m.To...), "\n"), in.Query) {
				matches = append(matches, m)
			}
		}
		limit := in.Limit
		if limit <= 0 {
			limit = defaultListLimit
		}
		return nil, listResult{Messages: matches[:min(limit, len(matches))], Total: len(matches)}, nil
	})

	mcp.AddTool(srv, &mcp.Tool{
		Name:        "get_message",
		Description: "Read one email: body text, links, possible verification codes, headers, and attachment names.",
		Annotations: &mcp.ToolAnnotations{ReadOnlyHint: true},
	}, func(_ context.Context, _ *mcp.CallToolRequest, in idArgs) (*mcp.CallToolResult, mcpMessage, error) {
		e, ok := s.store.Get(in.ID)
		if !ok {
			return nil, mcpMessage{}, fmt.Errorf("no message with id %q", in.ID)
		}
		return nil, toMCPMessage(e, in.IncludeHTML), nil
	})

	mcp.AddTool(srv, &mcp.Tool{
		Name: "wait_for_message",
		Description: "Return the newest email matching the filters, waiting for one to arrive if none has yet. " +
			"Clear the inbox first if an older matching email could be mistaken for the new one.",
		Annotations: &mcp.ToolAnnotations{ReadOnlyHint: true},
	}, func(ctx context.Context, _ *mcp.CallToolRequest, in waitArgs) (*mcp.CallToolResult, mcpMessage, error) {
		timeout := in.TimeoutSeconds
		if timeout <= 0 {
			timeout = defaultWaitSeconds
		}
		timer := time.NewTimer(time.Duration(min(timeout, maxWaitSeconds)) * time.Second)
		defer timer.Stop()
		// Subscribe before the first check so a message arriving in between is not missed.
		changes, cancel := s.store.Subscribe()
		defer cancel()
		for {
			if id, ok := newestMatch(s.store, in.To, in.Subject); ok {
				if e, ok := s.store.Get(id); ok {
					return nil, toMCPMessage(e, false), nil
				}
			}
			select {
			case <-changes:
			case <-timer.C:
				return nil, mcpMessage{}, fmt.Errorf("no matching message arrived within %d seconds", min(timeout, maxWaitSeconds))
			case <-ctx.Done():
				return nil, mcpMessage{}, ctx.Err()
			}
		}
	})

	mcp.AddTool(srv, &mcp.Tool{
		Name:        "delete_messages",
		Description: "Delete one email by ID, or clear the whole inbox when no ID is given.",
		Annotations: &mcp.ToolAnnotations{DestructiveHint: new(true)},
	}, func(_ context.Context, _ *mcp.CallToolRequest, in deleteArgs) (*mcp.CallToolResult, deleteResult, error) {
		if in.ID == "" {
			s.store.Clear()
			return nil, deleteResult{Deleted: "all"}, nil
		}
		if !s.store.Remove(in.ID) {
			return nil, deleteResult{}, fmt.Errorf("no message with id %q", in.ID)
		}
		return nil, deleteResult{Deleted: in.ID}, nil
	})

	return mcp.NewStreamableHTTPHandler(func(*http.Request) *mcp.Server { return srv },
		&mcp.StreamableHTTPOptions{Stateless: true, JSONResponse: true})
}
