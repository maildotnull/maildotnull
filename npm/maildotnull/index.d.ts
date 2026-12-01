export interface StartOptions {
  /** Web UI, provider APIs, and MCP port. Default 8025. */
  httpPort?: number;
  /** Plaintext SMTP port. Default 1025. */
  smtpPort?: number;
  /** SMTP port with STARTTLS. Default 1587. */
  startTLSPort?: number;
  /** SMTPS (implicit TLS) port. Default 1465. */
  smtpsPort?: number;
  /** Serve everything under this path prefix, e.g. "/mail". */
  basePath?: string;
  /** Messages kept in memory; the oldest are dropped. Default 1000. */
  maxMessages?: number;
  /** Largest accepted SMTP message in bytes. Default 104857600 (100 MB). */
  maxMessageSize?: number;
  /** Show the server's log output. Default false. */
  logs?: boolean;
  /** How long to wait for the server to answer, in milliseconds. Default 10000. */
  timeout?: number;
}

export interface MailDotNull {
  /** Base URL of the web UI, provider APIs, inbox API (`${url}/api/messages`), and MCP (`${url}/mcp`). */
  url: string;
  /** Plaintext SMTP port. */
  smtpPort: number;
  /** Stop the server. Resolves once the process has exited. */
  stop(): Promise<void>;
}

/** Start a MailDotNull server and resolve once its HTTP API answers. */
export function start(options?: StartOptions): Promise<MailDotNull>;

/** Absolute path of the prebuilt binary for this platform. */
export function binaryPath(): string;
