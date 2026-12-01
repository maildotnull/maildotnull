// MailDotNull — a local mail catcher that emulates the HTTP send APIs of
// popular email providers. Single binary: Go server + embedded Vite SPA.
package main

import (
	"embed"
	"flag"
	"fmt"
	"io/fs"
	"log"
	"net/http"
	"os"
	"strconv"

	"github.com/maildotnull/maildotnull/internal/smtpd"
	"github.com/maildotnull/maildotnull/internal/store"
	"github.com/maildotnull/maildotnull/internal/web"
)

// The Vite client build must exist before `go build` (see the pnpm build
// script); the binary is self-contained after that.
//
//go:embed all:dist/client
var clientFS embed.FS

// envOr returns the environment variable's value, or fallback when unset.
func envOr(name, fallback string) string {
	if v := os.Getenv(name); v != "" {
		return v
	}
	return fallback
}

// intFlag is like flag.Int but defaults to the environment variable.
func intFlag(name, env string, fallback int, usage string) *int {
	v := envOr(env, strconv.Itoa(fallback))
	n, err := strconv.Atoi(v)
	if err != nil {
		log.Fatalf("[maildotnull] %s must be a number, got %q", env, v)
	}
	return flag.Int(name, n, fmt.Sprintf("%s (env %s)", usage, env))
}

func main() {
	log.SetFlags(0)

	strFlag := func(name, env, fallback, usage string) *string {
		return flag.String(name, envOr(env, fallback), fmt.Sprintf("%s (env %s)", usage, env))
	}
	httpPort := strFlag("http-port", "MAILDOTNULL_HTTP_PORT", "8025", "web UI, provider APIs, and MCP port")
	smtpPort := strFlag("smtp-port", "MAILDOTNULL_SMTP_PORT", "1025", "plaintext SMTP port")
	startTLSPort := strFlag("starttls-port", "MAILDOTNULL_STARTTLS_PORT", "1587", "SMTP port with STARTTLS")
	smtpsPort := strFlag("smtps-port", "MAILDOTNULL_SMTPS_PORT", "1465", "SMTPS port (implicit TLS)")
	basePath := strFlag("base-path", "MAILDOTNULL_BASE_PATH", "", "serve everything under this path prefix, e.g. /mail")
	maxMessages := intFlag("max-messages", "MAILDOTNULL_MAX_MESSAGES", store.DefaultMaxMessages, "messages kept in memory; the oldest are dropped")
	maxMessageSize := intFlag("max-message-size", "MAILDOTNULL_MAX_MESSAGE_SIZE", 100<<20, "largest accepted SMTP message in bytes")
	flag.Usage = func() {
		fmt.Fprintf(flag.CommandLine.Output(), "Usage: maildotnull [flags]\n\nFlags (each falls back to its environment variable):\n")
		flag.PrintDefaults()
	}
	flag.Parse()
	if *maxMessages <= 0 || *maxMessageSize <= 0 {
		log.Fatal("[maildotnull] max-messages and max-message-size must be positive")
	}
	if *basePath != "" && (*basePath)[0] != '/' {
		log.Fatalf("[maildotnull] base path must start with /, got %q", *basePath)
	}

	spa, err := fs.Sub(clientFS, "dist/client")
	if err != nil {
		log.Fatal(err)
	}

	st := store.New(*maxMessages)

	if err := smtpd.Start(st, smtpd.Config{
		Port:            *smtpPort,
		StartTLSPort:    *startTLSPort,
		SMTPSPort:       *smtpsPort,
		MaxMessageBytes: int64(*maxMessageSize),
	}); err != nil {
		log.Fatalf("[maildotnull] SMTP startup failed: %v", err)
	}

	log.Printf("[maildotnull] web UI and provider APIs listening on port %s%s (all interfaces)", *httpPort, *basePath)
	// "[::]:" binds dual-stack so rootless podman/pasta can forward host ::1
	// (localhost) connections as well as IPv4.
	if err := http.ListenAndServe("[::]:"+*httpPort, web.NewHandler(st, spa, *basePath)); err != nil {
		log.Fatalf("[maildotnull] web server failed: %v", err)
	}
}
