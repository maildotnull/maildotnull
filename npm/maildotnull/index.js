// Programmatic API: start/stop a MailDotNull server from Node (e.g. in a test
// suite's global setup). The binary comes from the platform package npm
// installed via optionalDependencies (@maildotnull/<platform>-<arch>).
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";

const require = createRequire(import.meta.url);

/** Absolute path of the prebuilt binary for this platform. */
export function binaryPath() {
  const pkg = `@maildotnull/${process.platform}-${process.arch}`;
  const exe = process.platform === "win32" ? "maildotnull.exe" : "maildotnull";
  try {
    return require.resolve(`${pkg}/bin/${exe}`);
  } catch {
    throw new Error(
      `[maildotnull] no prebuilt binary for ${process.platform}-${process.arch} (${pkg} is not installed). ` +
        "Supported: linux, macOS, and Windows on x64 or arm64. Otherwise use Docker: docker run -p 8025:8025 -p 1025:1025 maildotnull/maildotnull",
    );
  }
}

const FLAGS = {
  httpPort: "--http-port",
  smtpPort: "--smtp-port",
  startTLSPort: "--starttls-port",
  smtpsPort: "--smtps-port",
  basePath: "--base-path",
  maxMessages: "--max-messages",
  maxMessageSize: "--max-message-size",
};

// Without this check, a server already on the port (e.g. a `pnpm dev`
// instance) would answer the readiness probe while ours exits.
function assertPortFree(port) {
  return new Promise((resolve, reject) => {
    const probe = createServer()
      .once("error", () => reject(new Error(`[maildotnull] port ${port} is already in use; pass a different httpPort`)))
      .listen(port, () => probe.close(resolve));
  });
}

/** Start a server and resolve once its HTTP API answers. */
export async function start(options = {}) {
  const { logs = false, timeout = 10_000, ...settings } = options;
  const args = Object.entries(settings).flatMap(([key, value]) => {
    if (!FLAGS[key]) throw new Error(`[maildotnull] unknown option "${key}"`);
    return [`${FLAGS[key]}=${value}`];
  });
  await assertPortFree(Number(settings.httpPort ?? 8025));
  const child = spawn(binaryPath(), args, { stdio: logs ? "inherit" : "ignore" });

  // A failed spawn emits "error" without "exit"; both mean the process is gone.
  let exited = null;
  const exit = new Promise((resolve) => {
    child.once("exit", (code) => resolve((exited = { code })));
    child.once("error", (error) => resolve((exited = { error })));
  });

  const url = `http://localhost:${settings.httpPort ?? 8025}${(settings.basePath ?? "").replace(/\/$/, "")}`;
  const stop = async () => {
    if (!exited) {
      child.kill();
      await exit;
    }
  };

  const deadline = Date.now() + timeout;
  try {
    for (;;) {
      if (exited?.error) throw exited.error;
      if (exited) throw new Error(`[maildotnull] server exited during startup (code ${exited.code}); run with { logs: true } to see why`);
      try {
        if ((await fetch(`${url}/api/messages`, { signal: AbortSignal.timeout(1000) })).ok) break;
      } catch {
        // not listening yet
      }
      if (Date.now() > deadline) throw new Error(`[maildotnull] server did not answer on ${url} within ${timeout}ms`);
      await sleep(100);
    }
  } catch (err) {
    await stop();
    throw err;
  }
  return { url, smtpPort: Number(settings.smtpPort ?? 1025), stop };
}
