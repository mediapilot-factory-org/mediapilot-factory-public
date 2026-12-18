import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { extname } from "node:path";
import { isIP } from "node:net";

const git = (...args) => execFileSync("git", args, { encoding: "utf8", maxBuffer: 32 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] });
const files = git("ls-files", "-z").split("\0").filter(Boolean);
if (!files.length) throw new Error("No tracked files to verify");
const findings = [];
const email = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/giu;
const invalidPath = /(?:^|\/)(?:\.env(?!\.example$)|[^/]+\.(?:pem|pfx|p12|key|log|bak|zip|7z))(?:$|\/)|^docs\/(?:governance|operations|runbooks|construction|superpowers|adr|addenda|editorial)\/|^ops\/s11\//iu;
const token = /\b(?:ghp_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,}|ghs_[A-Za-z0-9]{25,}|AKIA[A-Z0-9]{16}|sk-proj-[A-Za-z0-9_-]{20,}|xox[baprs]-[A-Za-z0-9-]{15,})\b/u;
const privateKey = /-----BEGIN (?:OPENSSH |RSA |EC |DSA |ENCRYPTED )?PRIVATE KEY-----[\r\n]+[A-Za-z0-9+/=]{24,}/u;
const host = /\b(?:vps-[0-9a-f]{6,}|mpf-prod-\d{2})\b/iu;
const credentials = /\b(?:postgres(?:ql)?|redis|amqp|https?):\/\/([^\s:/@"']+):([^\s/@"']+)@/giu;
const allowedTestUsers = /^(?:mediapilot|postgres|redis|user|test|fixture|example|dummy|local|admin|runtime)$/iu;
const allowedTestPasswords = /^(?:mediapilot[_-]test|postgres|test|fixture[-_a-z0-9]*|example[-_a-z0-9]*|dummy[-_a-z0-9]*|password|pass|redis|admin|local)$/iu;

function reservedIPv4(ip) {
  const [a, b, c] = ip.split(".").map(Number);
  return a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) ||
    (a === 192 && b === 0 && (c === 0 || c === 2)) ||
    (a === 192 && b === 88 && c === 99) ||
    (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
    (a === 203 && b === 0 && c === 113);
}

const fixtureIp = new Set(["8.8.8.8", "93.184.216.34"]);
for (const path of files) {
  if (invalidPath.test(path)) findings.push({ path, rule: "private-path" });
  const bytes = readFileSync(path);
  if (bytes.includes(0)) {
    const allowed = /^(?:docs\/evidence\/s[0-9][^/]*\/|apps\/scheduler\/tests\/youtube\/).+\.(?:png|jpg|mp4|wav)$/iu.test(path);
    if (!allowed) findings.push({ path, rule: "unreviewed-binary" });
    continue;
  }
  const text = bytes.toString("utf8");
  if (token.test(text) || privateKey.test(text)) findings.push({ path, rule: "credential-format" });
  if (host.test(text)) findings.push({ path, rule: "private-hostname" });
  for (const match of text.matchAll(email)) {
    const syntheticEmail = /^(?:[a-z-]+@test-project\.iam\.gserviceaccount\.com|(?:secret|pass)@(?:i\.ytimg\.com|upload\.youtube\.com)|password@host\.test)$/u.test(match[0]);
    if (syntheticEmail && /\/tests\//u.test(path)) continue;
    const domain = match[0].split("@")[1].toLowerCase();
    if (!/^(?:example\.(?:com|org|net|invalid|test)|[a-z0-9.-]+\.example\.(?:com|org|net|invalid|test)|users\.noreply\.github\.com|[^.]+\.invalid|[^.]+\.test)$/u.test(domain)) {
      findings.push({ path, rule: "unapproved-email" });
    }
  }
  for (const match of text.matchAll(credentials)) {
    const syntheticCredential = /^(?:synthetic-user:synthetic-password|user:secret|access:secret)$/u.test(`${match[1]}:${match[2]}`) && /\/tests\//u.test(path);
    if (!syntheticCredential && (!allowedTestUsers.test(match[1]) || !allowedTestPasswords.test(match[2]))) findings.push({ path, rule: "credential-url" });
  }
  for (const match of text.matchAll(/(?<![\d.])(?:\d{1,3}\.){3}\d{1,3}(?![\d.])/gu)) {
    if (isIP(match[0]) !== 4 || reservedIPv4(match[0])) continue;
    if (fixtureIp.has(match[0]) && (path === "scripts/check-public-confidentiality.mjs" || /(?:\.test\.|\/tests\/|\/qualification\/)/u.test(path))) continue;
    findings.push({ path, rule: "unapproved-ipv4" });
  }
}
try {
  const identities = git("log", "--all", "--format=%an%x09%ae%n%cn%x09%ce").split(/\r?\n/u).filter(Boolean);
  for (const identity of identities) {
    const [name, address] = identity.split("\t");
    const serviceIdentity = name === "GitHub" && address === ["noreply", "github.com"].join("@");
    if (!serviceIdentity && !/^[^@]+@users\.noreply\.github\.com$/iu.test(address)) findings.push({ path: "git-history", rule: "author-email" });
  }
} catch {
  if (process.env.GITHUB_ACTIONS === "true") throw new Error("Cannot verify commit metadata");
}
const unique = [...new Set(findings.map(({ path, rule }) => JSON.stringify({ path, rule })))].map(JSON.parse);
if (unique.length) {
  console.error(JSON.stringify({ files: files.length, findings: unique }, null, 2));
  process.exitCode = 1;
} else {
  console.log(JSON.stringify({ files: files.length, confidentiality: "PASS" }));
}
