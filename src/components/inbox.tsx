"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ComponentProps, CSSProperties, ReactNode, KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent } from "react";
import {
  Bot,
  CheckCheck,
  Download,
  FlaskConical,
  Globe,
  Mail,
  MailOpen,
  Maximize2,
  Minimize2,
  Monitor,
  Paperclip,
  Server,
  Smartphone,
  Tablet,
  Trash2,
  TriangleAlert,
  X,
} from "lucide-react";
import { Alert } from "@a31labs/rax/alert";
import { Badge } from "@a31labs/rax/badge";
import { Button, ButtonLink } from "@a31labs/rax/button";
import { CodeBlock } from "@a31labs/rax/code-block";
import { ConfirmDialog } from "@a31labs/rax/confirm-dialog";
import { EmptyState } from "@a31labs/rax/empty-state";
import { IconButton } from "@a31labs/rax/icon-button";
import { Indicator } from "@a31labs/rax/indicator";
import { KeyValueList } from "@a31labs/rax/key-value-list";
import { Menu, type MenuItem } from "@a31labs/rax/menu";
import { NumberInput } from "@a31labs/rax/number-input";
import { PageHeader } from "@a31labs/rax/page-header";
import { Panel, type PanelProps } from "@a31labs/rax/panel";
import { Popover } from "@a31labs/rax/popover";
import { SearchInput } from "@a31labs/rax/search-input";
import { SegmentedControl } from "@a31labs/rax/segmented-control";
import { Select } from "@a31labs/rax/select";
import { Highlight } from "@a31labs/rax/highlight";
import { Tabs } from "@a31labs/rax/tabs";
import { ThemeToggle, useMode } from "@a31labs/rax/theme-toggle";
import { cn } from "@/lib/utils";
import { DARK_CLIENTS, preparePreviewHtml } from "@/lib/dark-preview";
import type { EmailSummary, MailSource } from "@/lib/types";
import {
  extractLinks,
  runHtmlCheck,
  type CheckSeverity,
  type HtmlCheckFinding,
  type LinkCheckResult,
} from "@/lib/mail-checks";
import { PROVIDERS } from "@/lib/providers";
import type {
  ErrorTestingState,
  HttpFaultMode,
  HttpSource,
  ProviderFaultMode,
  SmtpAuthMode,
  SmtpFaultMode,
} from "@/lib/error-testing";

interface AttachmentMeta {
  filename: string;
  contentType: string;
  size: number;
  index: number;
}

interface EmailDetail {
  id: string;
  source: MailSource;
  from: string;
  to: string[];
  cc: string[];
  bcc: string[];
  replyTo?: string;
  subject: string;
  text?: string;
  html?: string;
  headers: Record<string, string>;
  attachments: AttachmentMeta[];
  raw?: string;
  receivedAt: string;
}

type Tab = "html" | "source" | "text" | "headers" | "raw" | "html-check" | "link-check";
type Device = "desktop" | "tablet" | "mobile";

const DEVICE_WIDTHS: Record<Device, string> = {
  desktop: "100%",
  tablet: "768px",
  mobile: "375px",
};

const DEVICES: { id: Device; label: string; icon: typeof Monitor }[] = [
  { id: "desktop", label: "Desktop", icon: Monitor },
  { id: "tablet", label: "Tablet (768px)", icon: Tablet },
  { id: "mobile", label: "Mobile (375px)", icon: Smartphone },
];

const timeFormat = new Intl.DateTimeFormat(undefined, {
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
});
const dateFormat = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
});
const dateTimeFormat = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "medium",
});

/** Time for today's mail, short date for anything older. */
function formatListTime(iso: string): string {
  const d = new Date(iso);
  return d.toDateString() === new Date().toDateString()
    ? timeFormat.format(d)
    : dateFormat.format(d);
}

const focusRing =
  "outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus";

/** Every mail source except SMTP — the HTTP provider APIs, in registry order. */
const HTTP_PROVIDER_SOURCES = Object.keys(PROVIDERS).filter((s) => s !== "smtp") as HttpSource[];

type ErrorTestingPatch = {
  http?: HttpFaultMode;
  providers?: Partial<Record<HttpSource, ProviderFaultMode>>;
  smtp?: SmtpFaultMode;
  smtpAuth?: SmtpAuthMode;
  delaySeconds?: number;
};

const HTTP_FAULT_OPTIONS: { value: HttpFaultMode; label: string }[] = [
  { value: "off", label: "Off" },
  { value: "delay", label: "Delay response" },
  { value: "rate-limit", label: "429 rate limit" },
  { value: "server-error", label: "500 server error" },
  { value: "timeout", label: "Timeout (no response)" },
];
const SMTP_FAULT_OPTIONS: { value: SmtpFaultMode; label: string }[] = [
  { value: "off", label: "Off" },
  { value: "delay", label: "Delay response" },
  { value: "timeout", label: "Timeout (no response)" },
  { value: "reject-temporary", label: "451 temporary reject" },
  { value: "reject-permanent", label: "550 permanent reject" },
];
const SMTP_AUTH_OPTIONS: { value: SmtpAuthMode; label: string }[] = [
  { value: "optional", label: "Optional" },
  { value: "required", label: "Required" },
];

function errorTestingActive(state: ErrorTestingState | null): boolean {
  if (!state) return false;
  if (state.smtp !== "off" || state.smtpAuth === "required") return true;
  return Object.values(state.providers).some((m) =>
    m === "inherit" ? state.http !== "off" : m !== "off"
  );
}

const RESIZE_KEY_STEP: Partial<Record<string, number>> = {
  ArrowLeft: -16,
  ArrowUp: -16,
  ArrowRight: 16,
  ArrowDown: 16,
};

/**
 * Drag-to-resize for one panel edge, persisted in localStorage. `size` is null
 * while the panel keeps its natural size; double-clicking the handle resets it.
 */
function useResizable<T extends HTMLElement>(
  key: string,
  axis: "x" | "y",
  limits: (el: T) => { min: number; max: number }
) {
  const [el, setEl] = useState<T | null>(null);
  const [size, setSize] = useState<number | null>(() => {
    const stored = localStorage.getItem(key);
    return stored === null ? null : Number(stored);
  });

  useEffect(() => {
    if (size === null) localStorage.removeItem(key);
    else localStorage.setItem(key, String(Math.round(size)));
  }, [key, size]);

  const measure = () => {
    const rect = el!.getBoundingClientRect();
    return axis === "x" ? rect.width : rect.height;
  };
  const clamp = (value: number) => {
    const { min, max } = limits(el!);
    return Math.min(Math.max(value, min), max);
  };

  const handleProps = {
    role: "separator",
    "aria-orientation": axis === "x" ? ("vertical" as const) : ("horizontal" as const),
    tabIndex: 0,
    onPointerDown(e: ReactPointerEvent<HTMLElement>) {
      if (e.button !== 0) return;
      e.preventDefault();
      // Pointer capture keeps the drag alive while the cursor crosses the mail iframe.
      const handle = e.currentTarget;
      handle.setPointerCapture(e.pointerId);
      const start = axis === "x" ? e.clientX : e.clientY;
      const startSize = measure();
      const move = (ev: PointerEvent) =>
        setSize(clamp(startSize + (axis === "x" ? ev.clientX : ev.clientY) - start));
      const end = () => {
        handle.removeEventListener("pointermove", move);
        handle.removeEventListener("lostpointercapture", end);
      };
      handle.addEventListener("pointermove", move);
      handle.addEventListener("lostpointercapture", end);
    },
    onDoubleClick: () => setSize(null),
    onKeyDown(e: ReactKeyboardEvent<HTMLElement>) {
      const step = RESIZE_KEY_STEP[e.key];
      if (step === undefined) return;
      e.preventDefault();
      setSize(clamp(measure() + step));
    },
  };

  return [setEl, size, handleProps] as const;
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function SourceBadge({ source }: { source: MailSource }) {
  return (
    <Badge
      className={cn(
        "shrink-0",
        PROVIDERS[source].color &&
          "border-[color-mix(in_oklab,var(--provider)_55%,transparent)] bg-[color-mix(in_oklab,var(--provider)_14%,var(--rax-surface))]",
        PROVIDERS[source].color
      )}
    >
      {PROVIDERS[source].label}
    </Badge>
  );
}

/** Rounded, outlined status chip in the header (Rax ChipGroup shape) that opens a popover. */
function HeaderChip({
  icon: Icon,
  label,
  labelClassName,
  detail,
  className,
  ...rest
}: {
  icon: typeof Server;
  label: string;
  labelClassName?: string;
  detail?: string;
} & ComponentProps<"button">) {
  return (
    <button
      type="button"
      {...rest}
      className={cn(
        "inline-flex h-8 shrink-0 items-center gap-2 whitespace-nowrap rounded-full border border-line-strong bg-surface px-3 text-sm font-medium text-ink transition-colors hover:bg-surface-2 data-[popup-open]:bg-surface-2",
        focusRing,
        className
      )}
    >
      <Icon aria-hidden className="size-4 shrink-0" />
      <span className={labelClassName}>{label}</span>
      {detail && (
        <span data-detail className="font-normal tabular-nums text-ink-2">
          {detail}
        </span>
      )}
    </button>
  );
}

function ErrorTestingPanel({
  state,
  onChange,
}: {
  state: ErrorTestingState | null;
  onChange: (patch: ErrorTestingPatch) => void;
}) {
  if (!state) return null;

  const rowTitle = "text-sm font-medium";
  const rowHint = "text-sm text-ink-2";
  const sectionTitle = "text-sm font-semibold";

  const commitDelay = (value: number | null) => {
    if (value !== null && value >= 1 && value <= 300 && value !== state.delaySeconds) {
      onChange({ delaySeconds: Math.round(value) });
    }
  };

  const turnAllOff = () =>
    onChange({
      http: "off",
      providers: Object.fromEntries(HTTP_PROVIDER_SOURCES.map((s) => [s, "inherit"])),
      smtp: "off",
      smtpAuth: "optional",
    });

  return (
    <div className="w-[34rem] max-w-[calc(100vw-3rem)] text-left">
      <div className="flex items-start justify-between gap-3 border-b pb-3">
        <div>
          <h3 className="flex items-center gap-2 font-semibold">
            <FlaskConical aria-hidden className="size-4 text-accent-icon" />
            Error testing
          </h3>
          <p className="mt-1 text-sm text-ink-2">
            Make MailDotNull misbehave to test your app&apos;s error handling. Failed sends are
            rejected with the provider&apos;s real error format and are not stored.
          </p>
        </div>
        <Button
          size="sm"
          className="shrink-0"
          onClick={turnAllOff}
          disabled={!errorTestingActive(state)}
        >
          Turn all off
        </Button>
      </div>

      <div className="py-3">
        <div className={sectionTitle}>HTTP provider APIs</div>
        <div className="mt-2 flex items-center justify-between gap-3">
          <div className="min-w-0">
            <div className={rowTitle}>All providers</div>
            <div className={rowHint}>Applies to every endpoint, unless overridden below</div>
          </div>
          <Select
            value={state.http}
            onValueChange={(http) => onChange({ http })}
            items={HTTP_FAULT_OPTIONS}
            aria-label="All providers"
            className="w-52 shrink-0"
          />
        </div>
        <div className="mt-3 grid grid-cols-1 gap-x-6 gap-y-2 sm:grid-cols-2">
          {HTTP_PROVIDER_SOURCES.map((source) => (
            <div key={source} className="flex items-center justify-between gap-2 text-sm">
              <span className="truncate text-ink-2">{PROVIDERS[source].label}</span>
              <Select
                value={state.providers[source]}
                onValueChange={(mode) => onChange({ providers: { [source]: mode } })}
                items={[{ value: "inherit", label: "Use global" }, ...HTTP_FAULT_OPTIONS]}
                aria-label={PROVIDERS[source].label}
                className="w-40 shrink-0"
              />
            </div>
          ))}
        </div>
      </div>

      <div className="border-t py-3">
        <div className={sectionTitle}>SMTP server</div>
        <div className="mt-2 space-y-3">
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <div className={rowTitle}>Incoming mail</div>
              <div className={rowHint}>Rejects and stalls happen at MAIL FROM</div>
            </div>
            <Select
              value={state.smtp}
              onValueChange={(smtp) => onChange({ smtp })}
              items={SMTP_FAULT_OPTIONS}
              aria-label="Incoming mail"
              className="w-52 shrink-0"
            />
          </div>
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <div className={rowTitle}>Authentication</div>
              <div className={rowHint}>
                &ldquo;Required&rdquo; rejects unauthenticated senders with 530 — any credentials
                still work
              </div>
            </div>
            <Select
              value={state.smtpAuth}
              onValueChange={(smtpAuth) => onChange({ smtpAuth })}
              items={SMTP_AUTH_OPTIONS}
              aria-label="Authentication"
              className="w-52 shrink-0"
            />
          </div>
        </div>
      </div>

      <div className="border-t py-3">
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <div className={rowTitle}>Delay duration</div>
            <div className={rowHint}>How long &ldquo;Delay response&rdquo; faults wait</div>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <NumberInput
              defaultValue={state.delaySeconds}
              min={1}
              max={300}
              onValueChange={commitDelay}
              aria-label="Delay duration in seconds"
              className="w-32"
            />
            <span className="text-sm text-ink-2">s</span>
          </div>
        </div>
      </div>

      <p className="border-t pt-3 text-sm text-ink-2">
        Scriptable via <code>PUT /api/error-testing</code> · resets on restart
      </p>
    </div>
  );
}

// Relative to the page, so it stays right under MAILDOTNULL_BASE_PATH.
const MCP_URL = new URL("mcp", document.baseURI).href;

const MCP_CLIENTS = [
  { id: "claude", label: "Claude Code", code: `claude mcp add --transport http maildotnull ${MCP_URL}` },
  {
    id: "cursor",
    label: "Cursor",
    code: JSON.stringify({ mcpServers: { maildotnull: { url: MCP_URL } } }, null, 2),
    file: ".cursor/mcp.json",
  },
  {
    id: "vscode",
    label: "VS Code",
    code: JSON.stringify({ servers: { maildotnull: { type: "http", url: MCP_URL } } }, null, 2),
    file: ".vscode/mcp.json",
  },
] as const;

type McpClientId = (typeof MCP_CLIENTS)[number]["id"];

const MCP_PITCH =
  "Let coding agents wait for an email, then follow its link or read its verification code.";

/** Cell padding shared by every SimpleTable cell. */
const CELL = "px-4 py-2 align-top";

/**
 * A compact static table in a flush Rax Panel. Rax's DataTable is for sortable, paged data and
 * always renders a row-count footer, which small reference tables don't need.
 */
function SimpleTable({
  columns,
  children,
  className,
  ...panel
}: {
  /** `shrink` sizes a column to its content; the remaining width goes to the others. */
  columns: { label: string; shrink?: boolean }[];
  children: ReactNode;
} & Omit<PanelProps, "children" | "flush">) {
  return (
    <Panel flush className={cn("overflow-x-auto", className)} {...panel}>
      <table className="w-full text-left text-sm">
        <thead className="bg-surface-2 text-ink-2">
          <tr className="border-b">
            {columns.map((c) => (
              <th key={c.label} className={cn(CELL, "font-semibold", c.shrink && "w-px whitespace-nowrap")}>
                {c.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="[&>tr]:border-b [&>tr:last-child]:border-0">{children}</tbody>
      </table>
    </Panel>
  );
}

type McpClient = (typeof MCP_CLIENTS)[number];

function McpClientSwitch({ value, onChange }: { value: McpClientId; onChange: (id: McpClientId) => void }) {
  return (
    <SegmentedControl
      label="MCP client"
      value={value}
      onValueChange={onChange}
      items={MCP_CLIENTS.map((c) => ({ value: c.id, label: c.label }))}
    />
  );
}

/** How to connect an AI agent to the built-in MCP server. */
function McpInstall({ client }: { client: McpClient }) {
  return (
    <div className="space-y-3 text-left">
      <CodeBlock code={client.code} title={"file" in client ? client.file : undefined} wrap />
      <p className="text-sm text-ink-2">
        Other clients: add <code>{MCP_URL}</code> as a Streamable HTTP MCP server.
      </p>
    </div>
  );
}

function useMcpClient() {
  const [clientId, setClientId] = useState<McpClientId>("claude");
  const client = MCP_CLIENTS.find((c) => c.id === clientId) ?? MCP_CLIENTS[0];
  return { clientId, setClientId, client };
}

function McpPopoverBody() {
  const mcp = useMcpClient();
  return (
    <div className="space-y-3">
      <McpClientSwitch value={mcp.clientId} onChange={mcp.setClientId} />
      <McpInstall client={mcp.client} />
    </div>
  );
}

function CheatSheet() {
  const mcp = useMcpClient();
  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto flex min-h-full max-w-6xl flex-col justify-center gap-4 p-4 sm:px-8 sm:py-5">
        <PageHeader
          level={2}
          title="Waiting for mail"
          icon={<Mail aria-hidden />}
          description="Point your service at one of these endpoints. Any API key works; nothing is delivered or persisted."
        />
        <SimpleTable
          aria-label="Endpoints"
          columns={[{ label: "Provider", shrink: true }, { label: "Endpoint", shrink: true }, { label: "Connect" }]}
        >
          {Object.entries(PROVIDERS).map(([key, p]) => (
            <tr key={key}>
              <td className={cn(CELL, "whitespace-nowrap font-semibold")}>{p.label}</td>
              <td className={cn(CELL, "whitespace-nowrap")}>
                <code>{p.endpoint}</code>
              </td>
              <td className={cn(CELL, "font-mono text-ink-2 [overflow-wrap:anywhere]")}>{p.hint}</td>
            </tr>
          ))}
        </SimpleTable>
        <Panel
          title="Use it from AI agents (MCP)"
          description={MCP_PITCH}
          icon={<Bot aria-hidden />}
          actions={<McpClientSwitch value={mcp.clientId} onChange={mcp.setClientId} />}
        >
          <McpInstall client={mcp.client} />
        </Panel>
        <p className="flex items-center gap-2 text-sm text-ink-2">
          <FlaskConical aria-hidden className="size-4 shrink-0" />
          You can also test errors — use the error-testing button in the header to simulate
          failures, delays, and timeouts.
        </p>
      </div>
    </div>
  );
}

/** Mirror the unread count in the tab: title prefix plus a badge drawn onto the favicon. */
function useUnreadBadge(unread: number) {
  useEffect(() => {
    document.title = unread > 0 ? `(${unread}) MailDotNull` : "MailDotNull";

    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 64;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    // Redraw the app logo (rounded primary square with an envelope) as the base icon.
    const primary =
      getComputedStyle(document.documentElement).getPropertyValue("--rax-accent").trim() ||
      "#3b62e0";
    ctx.beginPath();
    ctx.roundRect(0, 0, 64, 64, 14);
    ctx.fillStyle = primary;
    ctx.fill();
    ctx.strokeStyle = "#ffffff";
    ctx.lineWidth = 4.5;
    ctx.lineJoin = "round";
    ctx.beginPath();
    ctx.roundRect(13, 19, 38, 27, 4);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(15, 22);
    ctx.lineTo(32, 36);
    ctx.lineTo(49, 22);
    ctx.stroke();

    if (unread > 0) {
      ctx.beginPath();
      ctx.arc(45, 19, 17, 0, Math.PI * 2);
      ctx.fillStyle = "#ef4444";
      ctx.fill();
      ctx.lineWidth = 4;
      ctx.strokeStyle = "#ffffff";
      ctx.stroke();
      ctx.fillStyle = "#ffffff";
      const text = unread > 99 ? "99+" : String(unread);
      ctx.font = `bold ${text.length > 1 ? 16 : 23}px sans-serif`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(text, 45, 21);
    }

    // Override every icon link (favicon.ico, shortcut icon, …) so the browser
    // can't fall back to a static icon without the badge.
    const href = canvas.toDataURL("image/png");
    let links = document.querySelectorAll<HTMLLinkElement>('link[rel~="icon"]');
    if (links.length === 0) {
      const link = document.createElement("link");
      link.rel = "icon";
      document.head.appendChild(link);
      links = document.querySelectorAll<HTMLLinkElement>('link[rel~="icon"]');
    }
    for (const link of links) {
      link.type = "image/png";
      link.removeAttribute("sizes");
      link.href = href;
    }
  }, [unread]);
}

const SEVERITY_TONES: Record<CheckSeverity, "danger" | "warn" | "info"> = {
  error: "danger",
  warning: "warn",
  info: "info",
};

function HtmlCheckPane({ findings }: { findings: HtmlCheckFinding[] }) {
  if (findings.length === 0) {
    return (
      <div className="p-4 sm:p-6">
        <Alert tone="ok" title="No issues found">
          The HTML avoids features known to break in mail clients.
        </Alert>
      </div>
    );
  }
  return (
    <div className="space-y-3 p-4 sm:p-6">
      {findings.map((f, i) => (
        <Alert key={i} tone={SEVERITY_TONES[f.severity]} title={f.title}>
          {f.detail}
        </Alert>
      ))}
    </div>
  );
}

function LinkStatus({ result }: { result?: LinkCheckResult }) {
  if (!result) return <Badge tone="idle">not checked</Badge>;
  return (
    <Badge tone={result.ok ? "ok" : "danger"}>
      {result.status ?? result.error ?? "failed"}
    </Badge>
  );
}

function LinkCheckPane({ detail }: { detail: EmailDetail }) {
  const links = useMemo(() => extractLinks(detail.html, detail.text), [detail]);
  const [results, setResults] = useState<Record<string, LinkCheckResult>>({});
  const [checking, setChecking] = useState(false);
  const checkable = links.filter((l) => l.checkable);

  const check = async () => {
    setChecking(true);
    try {
      const res = await fetch("api/link-check", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ urls: checkable.map((l) => l.href) }),
      });
      if (res.ok) {
        const data: { results: LinkCheckResult[] } = await res.json();
        setResults(Object.fromEntries(data.results.map((r) => [r.url, r])));
      }
    } finally {
      setChecking(false);
    }
  };

  if (links.length === 0) {
    return (
      <div className="p-4 sm:p-6">
        <EmptyState title="No links found" />
      </div>
    );
  }
  return (
    <div className="p-4 sm:p-6">
      <SimpleTable
        title="Links"
        description="Checking requests each http(s) URL from this machine."
        actions={
          <Button
            variant="primary"
            size="sm"
            onClick={check}
            loading={checking}
            disabled={checkable.length === 0}
          >
            {`Check ${checkable.length} link${checkable.length === 1 ? "" : "s"}`}
          </Button>
        }
        columns={[{ label: "Status", shrink: true }, { label: "Link" }]}
      >
        {links.map((l) => (
          <tr key={l.href}>
            <td className={cn(CELL, "min-w-32 whitespace-nowrap")}>
              {l.checkable ? <LinkStatus result={results[l.href]} /> : <Badge tone="idle">skipped</Badge>}
            </td>
            <td className={CELL}>
              <div className="break-all font-mono">{l.href}</div>
              {l.label && <div className="truncate text-ink-2">{l.label}</div>}
            </td>
          </tr>
        ))}
      </SimpleTable>
    </div>
  );
}

/** Mirror the selected message in the URL so a refresh (or a shared link) reopens it. */
function setUrlId(id: string | null) {
  window.history.replaceState(null, "", id ? `?id=${id}` : window.location.pathname);
}

function downloadBlob(filename: string, content: string, type: string) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

function DownloadMenu({ detail }: { detail: EmailDetail }) {
  const items: MenuItem[] = [];
  if (detail.raw) {
    const raw = detail.raw;
    // HTTP-provider sends store the JSON request body as raw; SMTP/SES raw store MIME.
    const isJson = raw.trimStart().startsWith("{");
    items.push({
      label: "Raw message",
      icon: <Download aria-hidden />,
      onSelect: () =>
        downloadBlob(
          `${detail.id}${isJson ? ".json" : ".eml"}`,
          raw,
          isJson ? "application/json" : "message/rfc822"
        ),
    });
  }
  if (detail.html) {
    const html = detail.html;
    items.push({
      label: "HTML body",
      icon: <Download aria-hidden />,
      onSelect: () => downloadBlob(`${detail.id}.html`, html, "text/html"),
    });
  }
  if (detail.text) {
    const text = detail.text;
    items.push({
      label: "Text body",
      icon: <Download aria-hidden />,
      onSelect: () => downloadBlob(`${detail.id}.txt`, text, "text/plain"),
    });
  }
  for (const a of detail.attachments) {
    items.push({
      label: a.filename,
      description: formatSize(a.size),
      icon: <Paperclip aria-hidden />,
      href: `api/messages/${detail.id}/attachments/${a.index}`,
    });
  }
  if (items.length === 0) return null;

  return (
    <Menu
      align="end"
      trigger={<IconButton variant="ghost" label="Download" icon={<Download aria-hidden />} />}
      items={items}
    />
  );
}

function DetailPane({
  detail,
  read,
  onDelete,
  onClose,
  onToggleRead,
  fullscreen,
  onToggleFullscreen,
}: {
  detail: EmailDetail;
  read: boolean;
  onDelete: () => void;
  onClose: () => void;
  onToggleRead: () => void;
  fullscreen: boolean;
  onToggleFullscreen: () => void;
}) {
  // Dragging the handle below the header up shrinks the address/attachment rows.
  const [metaRef, metaHeight, metaHandleProps] = useResizable<HTMLDivElement>("maildotnull:meta-height", "y", (el) => ({
    min: 0,
    max: el.scrollHeight,
  }));
  const [tab, setTab] = useState<Tab>(detail.html ? "html" : detail.text ? "text" : "headers");
  const [device, setDevice] = useState<Device>("desktop");
  // null = follow the app theme; true/false = explicit override for the mail only.
  const [darkOverride, setDarkOverride] = useState<boolean | null>(null);
  const appDark = useMode().resolved === "dark";
  const [darkClientId, setDarkClientId] = useState(DARK_CLIENTS[0].id);
  const previewDark = darkOverride ?? appDark;
  const darkClient = previewDark
    ? (DARK_CLIENTS.find((c) => c.id === darkClientId) ?? DARK_CLIENTS[0])
    : null;
  const previewHtml = useMemo(
    () => (detail.html ? preparePreviewHtml(detail.html, darkClient) : detail.html),
    [detail.html, darkClient]
  );

  const htmlFindings = useMemo(
    () => (detail.html ? runHtmlCheck(detail.html, Boolean(detail.text)) : []),
    [detail.html, detail.text]
  );

  const tabs: { value: Tab; label: string; enabled: boolean }[] = [
    { value: "html", label: "HTML", enabled: Boolean(detail.html) },
    { value: "source", label: "Source", enabled: Boolean(detail.html) },
    { value: "text", label: "Text", enabled: Boolean(detail.text) },
    { value: "headers", label: "Headers", enabled: true },
    { value: "raw", label: "Raw", enabled: Boolean(detail.raw) },
    {
      value: "html-check",
      label: htmlFindings.length > 0 ? `HTML Check (${htmlFindings.length})` : "HTML Check",
      enabled: Boolean(detail.html),
    },
    { value: "link-check", label: "Link Check", enabled: Boolean(detail.html || detail.text) },
  ];

  const addresses = [
    { key: "From", value: detail.from },
    { key: "To", value: detail.to.join(", ") },
    { key: "Cc", value: detail.cc.join(", ") },
    { key: "Bcc", value: detail.bcc.join(", ") },
    { key: "Reply-To", value: detail.replyTo ?? "" },
  ]
    .filter((a) => a.value);

  const headers = Object.entries(detail.headers);

  return (
    <div className="flex h-full min-w-0 flex-1 flex-col">
      <div className="border-b bg-surface px-4 pt-3 sm:px-6 sm:pt-4">
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <SourceBadge source={detail.source} />
              <span className="whitespace-nowrap text-sm text-ink-2">
                {dateTimeFormat.format(new Date(detail.receivedAt))}
              </span>
            </div>
            <h2 className="mt-1 truncate text-lg font-bold">
              {detail.subject || <span className="font-normal text-ink-3">(no subject)</span>}
            </h2>
          </div>
          <div className="flex shrink-0 gap-1">
            <IconButton
              variant="ghost"
              label={fullscreen ? "Exit full screen" : "Full screen"}
              aria-pressed={fullscreen}
              onClick={onToggleFullscreen}
              icon={fullscreen ? <Minimize2 aria-hidden /> : <Maximize2 aria-hidden />}
            />
            <DownloadMenu detail={detail} />
            <IconButton
              variant="ghost"
              label={read ? "Mark as unread" : "Mark as read"}
              onClick={onToggleRead}
              icon={read ? <Mail aria-hidden /> : <MailOpen aria-hidden />}
            />
            <IconButton
              variant="ghost"
              label="Delete message"
              onClick={onDelete}
              icon={<Trash2 aria-hidden />}
            />
            <IconButton
              variant="ghost"
              label="Close"
              onClick={onClose}
              icon={<X aria-hidden />}
              className="lg:hidden"
            />
          </div>
        </div>
        <div
          ref={metaRef}
          style={metaHeight === null ? undefined : { maxHeight: metaHeight }}
          className="overflow-y-auto"
        >
          <KeyValueList items={addresses} className="mt-3" />
          {detail.attachments.length > 0 && (
            <div className="mt-3 flex flex-wrap gap-2">
              {detail.attachments.map((a) => (
                <ButtonLink
                  key={a.index}
                  size="sm"
                  href={`api/messages/${detail.id}/attachments/${a.index}`}
                >
                  <Paperclip aria-hidden className="size-4" />
                  <span className="max-w-48 truncate">{a.filename}</span>
                  <span className="font-normal text-ink-2">{formatSize(a.size)}</span>
                </ButtonLink>
              ))}
            </div>
          )}
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2">
          <Tabs
            value={tab}
            onValueChange={(v) => setTab(v as Tab)}
            items={tabs.filter((t) => t.enabled)}
            className="min-w-0 max-w-full overflow-x-auto [&_[role=tab]]:whitespace-nowrap"
          />
          {tab === "html" && detail.html && (
            <div className="mb-2 ml-auto flex items-center gap-2">
              <SegmentedControl
                label="Preview width"
                value={device}
                onValueChange={setDevice}
                items={DEVICES.map(({ id, label, icon: Icon }) => ({
                  value: id,
                  label: <Icon aria-hidden className="size-4" />,
                  ariaLabel: label,
                  title: label,
                }))}
              />
              <Select
                value={darkClient ? darkClient.id : "light"}
                onValueChange={(v) => {
                  setDarkOverride(v !== "light");
                  if (v !== "light") setDarkClientId(v);
                }}
                items={[
                  { value: "light", label: "Light" },
                  ...DARK_CLIENTS.map((c) => ({ value: c.id, label: `Dark · ${c.label}` })),
                ]}
                title={darkClient?.hint ?? "Mail rendered without a dark mode"}
                aria-label="Mail preview mode"
                className="w-52"
              />
            </div>
          )}
        </div>
      </div>
      <div
        {...metaHandleProps}
        aria-label="Resize message header"
        title="Drag to resize · double-click to reset"
        className={cn(
          "relative z-10 -mt-1.5 h-1.5 shrink-0 cursor-row-resize touch-none transition-colors hover:bg-accent-line active:bg-accent focus-visible:bg-accent-line",
          focusRing
        )}
      />
      <div className="min-h-0 flex-1 overflow-auto">
        {tab === "html" && detail.html && (
          <div className="flex h-full flex-col">
            <div className="flex min-h-0 flex-1 justify-center overflow-auto bg-surface-2">
              <iframe
                // Popups only, so links (forced to target=_blank) open in a real
                // tab. Scripts, same-origin access, and navigation stay blocked.
                sandbox="allow-popups allow-popups-to-escape-sandbox"
                srcDoc={previewHtml}
                title="HTML preview"
                style={{
                  width: DEVICE_WIDTHS[device],
                  maxWidth: "100%",
                  // Client backgrounds are data, not theme — Tailwind can't
                  // generate arbitrary classes at runtime.
                  backgroundColor: darkClient ? darkClient.bg : "#ffffff",
                }}
                className={cn("h-full shrink-0", device !== "desktop" && "border-x")}
              />
            </div>
          </div>
        )}
        {tab === "source" && detail.html && (
          <CodeBlock code={detail.html} language="html" wrap className="m-4 sm:m-6" />
        )}
        {tab === "text" && (
          <div className="max-w-3xl whitespace-pre-wrap p-4 leading-6 [overflow-wrap:anywhere] sm:p-6">{detail.text}</div>
        )}
        {tab === "raw" && detail.raw && (
          <CodeBlock code={detail.raw} wrap className="m-4 sm:m-6" />
        )}
        {tab === "html-check" && detail.html && (
          <HtmlCheckPane findings={htmlFindings} />
        )}
        {tab === "link-check" && <LinkCheckPane detail={detail} />}
        {tab === "headers" && (
          <div className="p-4 sm:p-6">
            {headers.length === 0 ? (
              <EmptyState title="No headers recorded" />
            ) : (
              <KeyValueList
                items={headers.map(([key, value]) => ({ key, value, mono: true }))}
                className="[overflow-wrap:anywhere]"
              />
            )}
          </div>
        )}
      </div>
    </div>
  );
}

export function Inbox() {
  const [messages, setMessages] = useState<EmailSummary[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<EmailDetail | null>(null);
  const [query, setQuery] = useState("");
  const [info, setInfo] = useState<"smtp" | "http" | "mcp" | "errors" | null>(null);
  const [errorTesting, setErrorTesting] = useState<ErrorTestingState | null>(null);
  const [fullscreenPref, setFullscreen] = useState(false);
  const fullscreen = fullscreenPref && detail !== null;
  const [sidebarRef, sidebarWidth, sidebarHandleProps] = useResizable<HTMLElement>("maildotnull:sidebar-width", "x", () => ({
    min: 240,
    max: Math.max(240, window.innerWidth - 400),
  }));
  const selectedIdRef = useRef(selectedId);
  // Open the newest message once on page load; never again (the logo resets to the start page).
  const autoOpenPending = useRef(true);

  useEffect(() => {
    selectedIdRef.current = selectedId;
  }, [selectedId]);

  const select = useCallback(async (id: string) => {
    setSelectedId(id);
    setUrlId(id);
    const res = await fetch(`api/messages/${id}`);
    if (res.ok) {
      setDetail(await res.json());
      setMessages((prev) => prev.map((m) => (m.id === id ? { ...m, read: true } : m)));
    }
  }, []);

  const refresh = useCallback(async () => {
    let res: Response;
    try {
      // Error-testing changes also emit the SSE change event, so refresh both here.
      fetch("api/error-testing")
        .then((r) => (r.ok ? r.json() : null))
        .then((s) => s && setErrorTesting(s))
        .catch(() => {});
      res = await fetch("api/messages");
    } catch {
      return; // server restarting; the SSE onerror fallback retries
    }
    if (!res.ok) return;
    const list: EmailSummary[] = await res.json();
    setMessages(list);
    if (autoOpenPending.current) {
      autoOpenPending.current = false;
      // A ?id= link takes precedence; it is restored by the effect below.
      const linkedId = new URLSearchParams(window.location.search).get("id");
      if (!linkedId && !selectedIdRef.current && list.length > 0) select(list[0].id);
    }
    if (selectedIdRef.current && !list.some((m) => m.id === selectedIdRef.current)) {
      setSelectedId(null);
      setDetail(null);
      setUrlId(null);
    }
  }, [select]);

  useEffect(() => {
    const initial = setTimeout(refresh, 0);
    const source = new EventSource("api/events");
    source.addEventListener("change", refresh);
    // If the stream drops (server restart), fall back to reconnect + refresh.
    source.onerror = () => setTimeout(refresh, 1000);
    return () => {
      clearTimeout(initial);
      source.close();
    };
  }, [refresh]);

  // Reopen the message from ?id= on load (a vanished id is cleaned up by refresh()).
  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get("id");
    if (!id) return;
    const t = setTimeout(() => select(id), 0);
    return () => clearTimeout(t);
  }, [select]);

  const remove = useCallback(
    async (id: string) => {
      await fetch(`api/messages/${id}`, { method: "DELETE" });
      if (selectedIdRef.current === id) {
        setSelectedId(null);
        setDetail(null);
        setUrlId(null);
      }
      refresh();
    },
    [refresh]
  );

  const setRead = useCallback(async (id: string, read: boolean) => {
    await fetch(`api/messages/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ read }),
    });
    setMessages((prev) => prev.map((m) => (m.id === id ? { ...m, read } : m)));
  }, []);

  const changeErrorTesting = useCallback(async (patch: ErrorTestingPatch) => {
    const res = await fetch("api/error-testing", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    });
    if (res.ok) setErrorTesting(await res.json());
  }, []);

  const markAllRead = useCallback(async () => {
    await fetch("api/messages", { method: "PATCH" });
    setMessages((prev) => prev.map((m) => (m.read ? m : { ...m, read: true })));
  }, []);

  const clearAll = useCallback(async () => {
    await fetch("api/messages", { method: "DELETE" });
    setSelectedId(null);
    setDetail(null);
    setUrlId(null);
    refresh();
  }, [refresh]);
  const [confirmClear, setConfirmClear] = useState(false);

  const filtered = query
    ? messages.filter((m) =>
        [m.subject, m.from, ...m.to, m.snippet, m.source]
          .join(" ")
          .toLowerCase()
          .includes(query.toLowerCase())
      )
    : messages;

  const unread = messages.filter((m) => !m.read).length;
  useUnreadBadge(unread);

  const goHome = useCallback(() => {
    setSelectedId(null);
    setDetail(null);
    setUrlId(null);
  }, []);

  // Leave full screen on Escape.
  useEffect(() => {
    if (!fullscreen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setFullscreen(false);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [fullscreen]);

  const infoProps = (id: NonNullable<typeof info>) => ({
    open: info === id,
    onOpenChange: (open: boolean) => setInfo(open ? id : null),
  });
  const errorsOn = errorTestingActive(errorTesting);

  return (
    <div className="flex h-dvh flex-col">
      <header
        className={cn(
          "flex h-14 shrink-0 items-center gap-2 border-b bg-surface px-3 sm:gap-3 sm:px-4",
          fullscreen && "hidden"
        )}
      >
        <button
          onClick={goHome}
          title="Show start page"
          aria-label={unread > 0 ? `Show start page, ${unread} unread` : "Show start page"}
          className={cn("flex items-center gap-3 rounded-ctl hover:opacity-80", focusRing)}
        >
          <Indicator label={unread > 0 ? unread : undefined} disabled={unread === 0} tone="danger">
            <span className="flex size-8 items-center justify-center rounded-ctl bg-accent">
              <Mail aria-hidden className="size-4.5 text-accent-ink" />
            </span>
          </Indicator>
          <h1 className="text-base font-bold">MailDotNull</h1>
        </button>
        <div className="ml-3 hidden items-center gap-2 sm:flex">
          <Popover
            {...infoProps("smtp")}
            className="max-w-[calc(100vw-2rem)]"
            aria-label="SMTP server"
            trigger={
              <HeaderChip icon={Server} label="SMTP" detail=":1025 · :1587 · :1465" />
            }
          >
            <div className="w-96 max-w-[calc(100vw-3rem)] space-y-3">
              <h3 className="font-semibold">SMTP server</h3>
              <KeyValueList
                items={[
                  { key: "Host", value: "localhost", mono: true },
                  { key: "Ports", value: "1025 (plain) · 1587 (STARTTLS) · 1465 (TLS)" },
                  {
                    key: "Auth",
                    value:
                      errorTesting?.smtpAuth === "required"
                        ? "required (any credentials)"
                        : "any credentials accepted",
                  },
                  { key: "TLS", value: "self-signed cert — accept it in your client" },
                ]}
              />
              <p className="text-sm text-ink-2">
                Override the ports with the <code>MAILDOTNULL_SMTP_PORT</code>,{" "}
                <code>MAILDOTNULL_STARTTLS_PORT</code>, and <code>MAILDOTNULL_SMTPS_PORT</code>{" "}
                environment variables.
              </p>
            </div>
          </Popover>
          <Popover
            {...infoProps("http")}
            className="max-w-[calc(100vw-2rem)]"
            aria-label="Emulated provider APIs"
            trigger={
              <HeaderChip icon={Globe} label="HTTP" detail={`:8025 · ${HTTP_PROVIDER_SOURCES.length} provider APIs`} />
            }
          >
            <div className="w-[28rem] max-w-[calc(100vw-3rem)] space-y-3">
              <div>
                <h3 className="font-semibold">Emulated provider APIs</h3>
                <p className="font-mono text-sm text-ink-2">http://localhost:8025</p>
              </div>
              <KeyValueList
                items={HTTP_PROVIDER_SOURCES.map((s) => ({
                  key: PROVIDERS[s].label,
                  value: PROVIDERS[s].endpoint,
                  mono: true,
                }))}
              />
              <p className="text-sm text-ink-2">
                Any API key is accepted.{" "}
                <button
                  onClick={() => {
                    setInfo(null);
                    goHome();
                  }}
                  className={cn("rounded-ctl text-accent-text hover:underline", focusRing)}
                >
                  Connection examples on the start page →
                </button>
              </p>
            </div>
          </Popover>
          <span className="hidden lg:contents">
            <Popover
              {...infoProps("mcp")}
              className="max-w-[calc(100vw-2rem)]"
              aria-label="MCP server for AI agents"
              trigger={
                <HeaderChip icon={Bot} label="MCP" />
              }
            >
              <div className="w-[38rem] max-w-[calc(100vw-3rem)] space-y-2">
                <h3 className="font-semibold">MCP server for AI agents</h3>
                <p className="text-sm text-ink-2">{MCP_PITCH}</p>
                <McpPopoverBody />
              </div>
            </Popover>
          </span>
        </div>
        <div className="ml-auto flex items-center gap-2">
          <Popover
            {...infoProps("errors")}
            className="max-h-[calc(100dvh-5rem)] max-w-[calc(100vw-2rem)] overflow-y-auto"
            aria-label="Error testing"
            trigger={
              <HeaderChip
                icon={errorsOn ? TriangleAlert : FlaskConical}
                label="Error testing"
                labelClassName="hidden md:inline"
                detail={errorsOn ? "on" : undefined}
                title="Configure error testing"
                aria-label={errorsOn ? "Error testing (on)" : "Error testing"}
                className={cn(
                  errorsOn &&
                    "border-warn bg-warn-soft text-warn-ink hover:bg-warn-soft data-[popup-open]:bg-warn-soft [&_[data-detail]]:text-warn-ink"
                )}
              />
            }
          >
            <ErrorTestingPanel state={errorTesting} onChange={changeErrorTesting} />
          </Popover>
          <Button
            size="sm"
            onClick={markAllRead}
            disabled={unread === 0}
            title="Mark all read"
            aria-label="Mark all read"
          >
            <CheckCheck aria-hidden className="size-4" />
            <span className="hidden sm:inline">Mark all read</span>
          </Button>
          <Button
            size="sm"
            onClick={() => setConfirmClear(true)}
            disabled={messages.length === 0}
            title="Clear all"
            aria-label="Clear all"
          >
            <Trash2 aria-hidden className="size-4" />
            <span className="hidden sm:inline">Clear all</span>
          </Button>
          <ThemeToggle />
        </div>
      </header>
      <ConfirmDialog
        open={confirmClear}
        onOpenChange={setConfirmClear}
        title="Delete all messages?"
        description={`All ${messages.length} messages are removed from the inbox. This cannot be undone.`}
        confirmLabel="Delete all messages"
        onConfirm={async () => {
          await clearAll();
          setConfirmClear(false);
        }}
      />

      <div className="flex min-h-0 flex-1">
        <aside
          ref={sidebarRef}
          style={
            sidebarWidth === null
              ? undefined
              : ({ "--sidebar-width": `${sidebarWidth}px` } as CSSProperties)
          }
          className={cn(
            "flex w-full flex-col border-r bg-surface lg:w-[var(--sidebar-width,24rem)] lg:shrink-0",
            selectedId && "hidden lg:flex",
            fullscreen && "lg:hidden"
          )}
        >
          <div className="border-b p-3">
            <SearchInput
              value={query}
              onValueChange={setQuery}
              placeholder="Search messages"
              aria-label="Search messages"
              spellCheck={false}
            />
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto">
            {filtered.length === 0 && (
              <p className="p-8 text-center text-sm text-ink-2">
                {messages.length === 0 ? "Waiting for mail…" : "No matches"}
              </p>
            )}
            {filtered.map((m) => (
              <button
                key={m.id}
                onClick={() => select(m.id)}
                aria-current={selectedId === m.id || undefined}
                className={cn(
                  // content-visibility keeps huge inboxes cheap without a virtualization library.
                  "block w-full border-b border-l-3 border-l-transparent px-4 py-3 text-left transition-colors hover:bg-surface-2 [content-visibility:auto] [contain-intrinsic-size:auto_6rem]",
                  "outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus",
                  selectedId === m.id && "border-l-accent bg-accent-soft hover:bg-accent-soft"
                )}
              >
                <div className="flex items-center gap-2">
                  {!m.read && (
                    <span className="size-2 shrink-0 rounded-full bg-accent">
                      <span className="sr-only">Unread</span>
                    </span>
                  )}
                  <span className={cn("min-w-0 truncate", m.read ? "font-medium" : "font-semibold")}>
                    <Highlight query={query}>{m.from}</Highlight>
                  </span>
                  <span className="ml-auto shrink-0 text-sm tabular-nums text-ink-2">
                    {formatListTime(m.receivedAt)}
                  </span>
                </div>
                <div className="mt-0.5 flex items-center gap-2">
                  <span
                    className={cn("min-w-0 truncate", m.read ? "text-ink-2" : "font-medium")}
                  >
                    {m.subject ? (
                      <Highlight query={query}>{m.subject}</Highlight>
                    ) : (
                      <span className="text-ink-3">(no subject)</span>
                    )}
                  </span>
                  {m.hasAttachments && (
                    <Paperclip aria-label="Has attachments" className="size-4 shrink-0 text-ink-2" />
                  )}
                  <span className="ml-auto shrink-0">
                    <SourceBadge source={m.source} />
                  </span>
                </div>
                {m.snippet && (
                  <div className="mt-0.5 truncate text-sm text-ink-2">
                    <Highlight query={query}>{m.snippet}</Highlight>
                  </div>
                )}
              </button>
            ))}
          </div>
        </aside>
        <div
          {...sidebarHandleProps}
          aria-label="Resize message list"
          title="Drag to resize · double-click to reset"
          className={cn(
            "relative z-10 -ml-1 hidden w-1.5 shrink-0 cursor-col-resize touch-none transition-colors hover:bg-accent-line active:bg-accent focus-visible:bg-accent-line lg:block",
            focusRing,
            fullscreen && "lg:hidden"
          )}
        />

        <main className={cn("min-w-0 flex-1 bg-bg", !selectedId && "hidden lg:block")}>
          {detail ? (
            <DetailPane
              key={detail.id}
              detail={detail}
              read={messages.find((m) => m.id === detail.id)?.read ?? true}
              onDelete={() => remove(detail.id)}
              onToggleRead={() => {
                const read = messages.find((m) => m.id === detail.id)?.read ?? true;
                setRead(detail.id, !read);
              }}
              onClose={goHome}
              fullscreen={fullscreen}
              onToggleFullscreen={() => setFullscreen(!fullscreen)}
            />
          ) : (
            <CheatSheet />
          )}
        </main>
      </div>
    </div>
  );
}
