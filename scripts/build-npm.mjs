// Builds the npm packages behind `npx maildotnull` into dist/npm/:
//   dist/npm/maildotnull           — CLI launcher + Node API (npm/maildotnull) + optionalDependencies
//   dist/npm/<platform>-<arch>     — @maildotnull/<platform>-<arch>, one prebuilt binary each
// npm installs only the platform package whose os/cpu match the machine.
// Requires the Vite client build (dist/client) to exist first.
//
// Usage: node scripts/build-npm.mjs 1.2.0
import { execFileSync } from "node:child_process";
import { copyFileSync, cpSync, mkdirSync, rmSync, writeFileSync } from "node:fs";

const version = process.argv[2]?.replace(/^v/, "");
if (!version) {
  console.error("usage: node scripts/build-npm.mjs <version>");
  process.exit(1);
}

// [npm os, npm cpu, GOOS, GOARCH]
const TARGETS = [
  ["linux", "x64", "linux", "amd64"],
  ["linux", "arm64", "linux", "arm64"],
  ["darwin", "x64", "darwin", "amd64"],
  ["darwin", "arm64", "darwin", "arm64"],
  ["win32", "x64", "windows", "amd64"],
  ["win32", "arm64", "windows", "arm64"],
];

const common = {
  version,
  license: "MIT",
  repository: { type: "git", url: "git+https://github.com/maildotnull/maildotnull.git" },
  homepage: "https://maildotnull.github.io/maildotnull/",
};
const writeJSON = (path, data) => writeFileSync(path, JSON.stringify(data, null, 2) + "\n");

rmSync("dist/npm", { recursive: true, force: true });

for (const [os, cpu, goos, goarch] of TARGETS) {
  const dir = `dist/npm/${os}-${cpu}`;
  const exe = os === "win32" ? "maildotnull.exe" : "maildotnull";
  mkdirSync(`${dir}/bin`, { recursive: true });
  execFileSync("go", ["build", "-trimpath", "-ldflags=-s -w", "-o", `${dir}/bin/${exe}`, "."], {
    stdio: "inherit",
    env: { ...process.env, CGO_ENABLED: "0", GOOS: goos, GOARCH: goarch },
  });
  writeJSON(`${dir}/package.json`, {
    name: `@maildotnull/${os}-${cpu}`,
    description: `MailDotNull binary for ${os}-${cpu}. Install "maildotnull" instead.`,
    ...common,
    os: [os],
    cpu: [cpu],
    files: ["bin"],
  });
  // npm adds README and LICENSE to every package, even with a files list.
  copyFileSync("LICENSE", `${dir}/LICENSE`);
  writeFileSync(
    `${dir}/README.md`,
    `# @maildotnull/${os}-${cpu}

The prebuilt [MailDotNull](https://github.com/maildotnull/maildotnull) binary for ${os}-${cpu}.

Don't install this package directly. Use [\`maildotnull\`](https://www.npmjs.com/package/maildotnull) instead —
it picks the binary for your platform automatically:

\`\`\`bash
npx maildotnull
\`\`\`

Then open http://localhost:8025. See the [MailDotNull README](https://github.com/maildotnull/maildotnull#readme) for everything else.
`
  );
  console.log(`built ${dir}`);
}

const main = "dist/npm/maildotnull";
cpSync("npm/maildotnull", main, { recursive: true });
copyFileSync("README.md", `${main}/README.md`);
copyFileSync("LICENSE", `${main}/LICENSE`);
writeJSON(`${main}/package.json`, {
  name: "maildotnull",
  description: "Local mail catcher and mock server for Resend, SendGrid, Mailjet, Mailgun, Postmark, Brevo, Amazon SES, and SMTP.",
  ...common,
  type: "module",
  bin: { maildotnull: "bin/maildotnull.js" },
  exports: { ".": { types: "./index.d.ts", default: "./index.js" } },
  types: "index.d.ts",
  files: ["bin", "index.js", "index.d.ts"],
  engines: { node: ">=18" },
  keywords: ["email", "smtp", "mail-catcher", "mock", "resend", "sendgrid", "mailgun", "postmark", "ses", "testing"],
  optionalDependencies: Object.fromEntries(TARGETS.map(([os, cpu]) => [`@maildotnull/${os}-${cpu}`, version])),
});
console.log(`built ${main}`);
