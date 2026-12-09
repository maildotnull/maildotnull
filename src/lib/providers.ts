import type { MailSource } from "./types";

export interface ProviderInfo {
  label: string;
  /**
   * Badge tint: sets `--provider` to a Rax categorical colour (`--rax-chart-1…6`) so the
   * provider is recognisable at a glance. Full class strings so Tailwind can see them.
   */
  color?: string;
  /** Endpoint shown in the connection cheat-sheet */
  endpoint: string;
  /** How to point the client/SDK at MailDotNull */
  hint: string;
}

export const PROVIDERS: Record<MailSource, ProviderInfo> = {
  smtp: {
    label: "SMTP",
    endpoint: "smtp://localhost:1025",
    hint: "STARTTLS :1587 · TLS :1465 · self-signed cert, any credentials",
  },
  resend: {
    label: "Resend",
    color: "[--provider:var(--rax-ink)]",
    endpoint: "POST /emails",
    hint: 'new Resend("re_mock", { baseUrl: "http://localhost:8025" })',
  },
  sendgrid: {
    label: "SendGrid",
    color: "[--provider:var(--rax-chart-1)]",
    endpoint: "POST /v3/mail/send",
    hint: 'client.setDefaultRequest("baseUrl", "http://localhost:8025")',
  },
  mailjet: {
    label: "Mailjet",
    color: "[--provider:var(--rax-chart-6)]",
    endpoint: "POST /v3.1/send",
    hint: 'new Mailjet({ apiKey, apiSecret, config: { host: "localhost:8025" } })',
  },
  mailgun: {
    label: "Mailgun",
    color: "[--provider:var(--rax-chart-2)]",
    endpoint: "POST /v3/{domain}/messages",
    hint: 'mailgun.client({ username: "api", key: "mock", url: "http://localhost:8025" })',
  },
  postmark: {
    label: "Postmark",
    color: "[--provider:var(--rax-chart-4)]",
    endpoint: "POST /email",
    hint: 'new ServerClient("mock", { requestHost: "localhost:8025", useHttps: false })',
  },
  brevo: {
    label: "Brevo",
    color: "[--provider:var(--rax-chart-3)]",
    endpoint: "POST /v3/smtp/email",
    hint: 'set the SDK base path to "http://localhost:8025/v3"',
  },
  ses: {
    label: "Amazon SES",
    color: "[--provider:var(--rax-chart-5)]",
    endpoint: "POST /v2/email/outbound-emails",
    hint: 'new SESv2Client({ endpoint: "http://localhost:8025", credentials: { accessKeyId: "mock", secretAccessKey: "mock" } })',
  },
};
