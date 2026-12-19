#!/usr/bin/env node
// proj-deck company server: serves the editor, signs people in with a one-time code sent to
// their work email (allowed domains only), keeps a profile per person, and saves decks to one
// company GitHub repository on their behalf. Nobody needs a GitHub account: the server holds the
// GitHub token, and every commit carries the person's name and email as its author.
//
// Node 22+, no dependencies. Configuration is environment variables; see README.md.
import http from "node:http";
import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { sendMail } from "./smtp.mjs";

const env = process.env;
const here = path.dirname(fileURLToPath(import.meta.url));
const config = {
  port: Number(env.PORT ?? 8080),
  publicDir: path.resolve(env.PUBLIC_DIR ?? path.join(here, "../../editor/dist")),
  dataDir: path.resolve(env.DATA_DIR ?? path.join(here, "../data")),
  /** "owner/repo" of the company presentations repository. */
  repo: env.GITHUB_REPO ?? "",
  branch: env.GITHUB_BRANCH ?? "main",
  folder: (env.DECKS_FOLDER ?? "presentations").replace(/^\/+|\/+$/g, ""),
  templates: (env.TEMPLATES_FOLDER ?? "templates").replace(/^\/+|\/+$/g, ""),
  githubToken: env.GITHUB_TOKEN ?? "",
  /** For GitHub Enterprise Server: https://github.example.com/api/v3 */
  githubApi: (env.GITHUB_API ?? "https://api.github.com").replace(/\/+$/, ""),
  allowedDomains: (env.ALLOWED_DOMAINS ?? "").split(",").map((d) => d.trim().toLowerCase().replace(/^@/, "")).filter(Boolean),
  smtpUrl: env.SMTP_URL ?? "",
  mailFrom: env.MAIL_FROM ?? "proj-deck <no-reply@localhost>",
  sessionDays: Number(env.SESSION_DAYS ?? 7),
  /** Set when the server is reached over HTTPS (directly or behind a proxy): cookies get Secure. */
  secureCookies: (env.PUBLIC_URL ?? "").startsWith("https://") || env.SECURE_COOKIES === "1",
  /** Development only: print sign-in codes to the console instead of emailing them. */
  devCodes: env.DEV_PRINT_CODES === "1",
  botName: env.COMMITTER_NAME ?? "proj-deck",
  botEmail: env.COMMITTER_EMAIL ?? "proj-deck@users.noreply.github.com",
};
const [OWNER, REPO] = config.repo.split("/");
const SECRET = loadSecret();

// ------------------------------------------------------------------ storage

/** Small JSON files in DATA_DIR: users (profiles) and sessions. Written atomically. */
function jsonFile(name, fallback) {
  const file = path.join(config.dataDir, name);
  let value = fallback;
  try {
    value = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    /* first start */
  }
  let pending = null;
  return {
    get: () => value,
    save() {
      clearTimeout(pending);
      pending = setTimeout(() => {
        const tmp = `${file}.${process.pid}.tmp`;
        fs.mkdirSync(config.dataDir, { recursive: true });
        fs.writeFileSync(tmp, JSON.stringify(value, null, 2), { mode: 0o600 });
        fs.renameSync(tmp, file);
      }, 50);
    },
  };
}
function loadSecret() {
  const file = path.join(config.dataDir, "secret");
  try {
    return fs.readFileSync(file, "utf8").trim();
  } catch {
    fs.mkdirSync(config.dataDir, { recursive: true });
    const s = crypto.randomBytes(32).toString("hex");
    fs.writeFileSync(file, s, { mode: 0o600 });
    return s;
  }
}
/** users: { [email]: { name, created, lastLogin } }. Delete someone here to revoke them at once. */
const users = jsonFile("users.json", {});
/** sessions: { [sha256(token)]: { email, expires } } */
const sessions = jsonFile("sessions.json", {});
/** Pending codes, in memory: { [email]: { hash, expires, attempts } } */
const codes = new Map();
const hmac = (s) => crypto.createHmac("sha256", SECRET).update(s).digest("hex");

// ------------------------------------------------------------------ helpers

const MAX_BODY = 150 * 1024 * 1024; // base64 media blobs can be large
function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (c) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(Object.assign(new Error("request too large"), { status: 413 }));
        req.destroy();
      } else chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}
function send(res, status, body, headers = {}) {
  const json = typeof body === "string" ? body : JSON.stringify(body);
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...headers });
  res.end(json);
}
const cookieOf = (req, name) => (req.headers.cookie ?? "").split(/;\s*/).find((c) => c.startsWith(name + "="))?.slice(name.length + 1);
const sessionCookie = (token, maxAge) => `pd_session=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${config.secureCookies ? "; Secure" : ""}`;

function currentUser(req) {
  const token = cookieOf(req, "pd_session");
  if (!token) return null;
  const s = sessions.get()[hmac(token)];
  if (!s || s.expires < Date.now()) return null;
  const u = users.get()[s.email];
  return u ? { email: s.email, name: u.name } : null; // removed users are signed out
}

/** Simple fixed-window rate limits, in memory. */
const hits = new Map();
function limited(key, max, windowMs) {
  const now = Date.now();
  const h = hits.get(key);
  if (!h || h.reset < now) {
    hits.set(key, { n: 1, reset: now + windowMs });
    return false;
  }
  return ++h.n > max;
}
setInterval(() => {
  const now = Date.now();
  for (const [k, v] of hits) if (v.reset < now) hits.delete(k);
  for (const [k, v] of codes) if (v.expires < now) codes.delete(k);
  const s = sessions.get();
  let changed = false;
  for (const k of Object.keys(s)) if (s[k].expires < now) delete s[k], (changed = true);
  if (changed) sessions.save();
}, 60_000).unref();

const emailOk = (e) => /^[^\s@<>()]+@[^\s@<>()]+\.[^\s@<>()]+$/.test(e) && e.length <= 254;
const domainOk = (e) => config.allowedDomains.includes(e.split("@")[1]);
const nameFromEmail = (e) =>
  e
    .split("@")[0]
    .split(/[._-]+/)
    .filter(Boolean)
    .map((p) => p[0].toUpperCase() + p.slice(1))
    .join(" ");

// ------------------------------------------------------------------ API

async function api(req, res, url) {
  const ip = req.socket.remoteAddress ?? "?";
  // State-changing requests must come from the editor's own scripts (blocks cross-site forms).
  if (req.method !== "GET" && req.headers["x-requested-with"] !== "proj-deck") return send(res, 403, { error: "missing X-Requested-With header" });

  if (url.pathname === "/api/config" && req.method === "GET") {
    const user = currentUser(req);
    return send(res, 200, { server: true, owner: OWNER, repo: REPO, branch: config.branch, folder: config.folder, templates: config.templates, user, domains: config.allowedDomains });
  }

  if (url.pathname === "/api/auth/request" && req.method === "POST") {
    const { email: raw } = JSON.parse((await readBody(req)).toString() || "{}");
    const email = String(raw ?? "").trim().toLowerCase();
    if (!emailOk(email)) return send(res, 400, { error: "Enter a valid email address." });
    if (!domainOk(email)) return send(res, 403, { error: `Use your work email (${config.allowedDomains.map((d) => "@" + d).join(", ")}).` });
    if (limited(`req:${email}`, 3, 10 * 60_000) || limited(`ip:${ip}`, 20, 60 * 60_000)) return send(res, 429, { error: "Too many codes requested. Wait a few minutes." });
    const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, "0");
    codes.set(email, { hash: hmac(`${email}|${code}`), expires: Date.now() + 10 * 60_000, attempts: 0 });
    const text = `Your proj-deck sign-in code is ${code}\n\nIt expires in 10 minutes. If you didn't ask for it, ignore this email.\n`;
    if (config.devCodes) console.log(`[dev] sign-in code for ${email}: ${code}`);
    else
      try {
        await sendMail(config.smtpUrl, { from: config.mailFrom, to: email, subject: `proj-deck sign-in code: ${code}`, text });
      } catch (e) {
        console.error("email failed:", e.message);
        return send(res, 502, { error: "Couldn't send the email. Ask your administrator to check the mail settings." });
      }
    return send(res, 200, { ok: true });
  }

  if (url.pathname === "/api/auth/verify" && req.method === "POST") {
    const body = JSON.parse((await readBody(req)).toString() || "{}");
    const email = String(body.email ?? "").trim().toLowerCase();
    const code = String(body.code ?? "").replace(/\s+/g, "");
    const pending = codes.get(email);
    if (!pending || pending.expires < Date.now()) return send(res, 400, { error: "The code has expired. Ask for a new one." });
    if (++pending.attempts > 5) {
      codes.delete(email);
      return send(res, 429, { error: "Too many wrong codes. Ask for a new one." });
    }
    const ok = crypto.timingSafeEqual(Buffer.from(pending.hash), Buffer.from(hmac(`${email}|${code}`)));
    if (!ok) return send(res, 400, { error: "That code isn't right." });
    codes.delete(email);
    const all = users.get();
    // First sign-in creates the profile.
    all[email] ??= { name: nameFromEmail(email), created: new Date().toISOString() };
    all[email].lastLogin = new Date().toISOString();
    users.save();
    const token = crypto.randomBytes(32).toString("base64url");
    const maxAge = Math.round(config.sessionDays * 86400);
    sessions.get()[hmac(token)] = { email, expires: Date.now() + maxAge * 1000 };
    sessions.save();
    return send(res, 200, { user: { email, name: all[email].name } }, { "Set-Cookie": sessionCookie(token, maxAge) });
  }

  if (url.pathname === "/api/auth/logout" && req.method === "POST") {
    const token = cookieOf(req, "pd_session");
    if (token) delete sessions.get()[hmac(token)], sessions.save();
    return send(res, 200, { ok: true }, { "Set-Cookie": sessionCookie("", 0) });
  }

  const user = currentUser(req);
  if (!user) return send(res, 401, { error: "Sign in first." });

  if (url.pathname === "/api/me" && req.method === "PUT") {
    const { name } = JSON.parse((await readBody(req)).toString() || "{}");
    const clean = String(name ?? "").trim().slice(0, 100);
    if (!clean) return send(res, 400, { error: "Enter a name." });
    users.get()[user.email].name = clean;
    users.save();
    return send(res, 200, { user: { ...user, name: clean } });
  }

  if (url.pathname.startsWith("/api/github/")) return github(req, res, url, user);
  return send(res, 404, { error: "not found" });
}

/**
 * GitHub, on the person's behalf, limited to the calls the editor needs on the one company
 * repository. New commits get the person as author and the server as committer.
 */
const ALLOWED = [
  ["GET", /^$/],
  ["GET", /^branches\/[^/]+$/],
  ["GET", /^git\/ref\/heads\/.+$/],
  ["GET", /^git\/commits\/[0-9a-f]{40}$/],
  ["GET", /^git\/trees\/[0-9a-f]{40}$/],
  ["GET", /^contents\/.+$/],
  ["GET", /^commits$/],
  ["POST", /^git\/blobs$/],
  ["POST", /^git\/trees$/],
  ["POST", /^git\/commits$/],
  ["POST", /^git\/refs$/],
  ["PATCH", /^git\/refs\/heads\/.+$/],
];
async function github(req, res, url, user) {
  const prefix = `/api/github/repos/${OWNER}/${REPO}`;
  if (url.pathname !== prefix && !url.pathname.startsWith(prefix + "/")) return send(res, 403, { error: "only the company presentations repository is available" });
  const rest = url.pathname.slice(prefix.length).replace(/^\//, "");
  if (rest.split("/").includes("..") || !ALLOWED.some(([m, re]) => m === req.method && re.test(rest))) return send(res, 403, { error: `not allowed: ${req.method} ${rest}` });
  let body;
  if (req.method !== "GET") {
    const raw = (await readBody(req)).toString();
    if (rest === "git/commits") {
      // Who changed what: the signed-in person is the author.
      const c = JSON.parse(raw);
      const now = new Date().toISOString();
      c.author = { name: user.name, email: user.email, date: now };
      c.committer = { name: config.botName, email: config.botEmail, date: now };
      body = JSON.stringify(c);
    } else if (rest === "git/refs" || rest.startsWith("git/refs/heads/")) {
      // Only the configured branch may be created or moved, and never force-pushed.
      const r = JSON.parse(raw);
      if (rest === "git/refs" && r.ref !== `refs/heads/${config.branch}`) return send(res, 403, { error: "only the configured branch can be created" });
      if (rest !== "git/refs" && rest !== `git/refs/heads/${config.branch}`) return send(res, 403, { error: "only the configured branch can be updated" });
      r.force = false;
      body = JSON.stringify(r);
    } else body = raw;
  }
  const upstream = await fetch(`${config.githubApi}/repos/${OWNER}/${REPO}${rest ? "/" + rest : ""}${url.search}`, {
    method: req.method,
    headers: {
      Accept: req.headers.accept ?? "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      Authorization: `Bearer ${config.githubToken}`,
      "User-Agent": "proj-deck-server",
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    body,
  });
  const buf = Buffer.from(await upstream.arrayBuffer());
  res.writeHead(upstream.status, { "Content-Type": upstream.headers.get("content-type") ?? "application/octet-stream", "Cache-Control": "no-store" });
  res.end(buf);
}

// ------------------------------------------------------------------ static files

const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".wasm": "application/wasm", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".ttf": "font/ttf", ".woff2": "font/woff2", ".webm": "video/webm", ".mp4": "video/mp4", ".ico": "image/x-icon" };
async function serveStatic(req, res, url) {
  let file = path.join(config.publicDir, decodeURIComponent(url.pathname));
  if (!file.startsWith(config.publicDir)) return send(res, 403, { error: "forbidden" });
  try {
    if ((await fsp.stat(file)).isDirectory()) file = path.join(file, "index.html");
  } catch {
    file = path.join(config.publicDir, "index.html"); // the editor handles its own routes
  }
  try {
    const data = await fsp.readFile(file);
    const ext = path.extname(file);
    // Hashed build files can be cached for good; the page itself never.
    const cache = /\/assets\//.test(file) ? "public, max-age=31536000, immutable" : "no-cache";
    res.writeHead(200, { "Content-Type": TYPES[ext] ?? "application/octet-stream", "Cache-Control": cache, "X-Content-Type-Options": "nosniff", "Referrer-Policy": "same-origin" });
    res.end(data);
  } catch {
    send(res, 404, { error: "Editor not built. Run `pnpm build` and set PUBLIC_DIR." });
  }
}

// ------------------------------------------------------------------ start

function checkConfig() {
  const problems = [];
  if (!OWNER || !REPO) problems.push("GITHUB_REPO (owner/repo) is required");
  if (!config.githubToken) problems.push("GITHUB_TOKEN is required");
  if (!config.allowedDomains.length) problems.push("ALLOWED_DOMAINS is required (e.g. example.com)");
  if (!config.smtpUrl && !config.devCodes) problems.push("SMTP_URL is required (or DEV_PRINT_CODES=1 for local testing)");
  return problems;
}

export function createServer() {
  return http.createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    try {
      if (url.pathname.startsWith("/api/")) await api(req, res, url);
      else if (req.method === "GET" || req.method === "HEAD") await serveStatic(req, res, url);
      else send(res, 405, { error: "method not allowed" });
    } catch (e) {
      if (!res.headersSent) send(res, e.status ?? (e instanceof SyntaxError ? 400 : 500), { error: e.status ? e.message : e instanceof SyntaxError ? "bad JSON" : "server error" });
      if (!e.status && !(e instanceof SyntaxError)) console.error(e);
    }
  });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const problems = checkConfig();
  if (problems.length) {
    console.error("proj-deck server can't start:\n  - " + problems.join("\n  - "));
    process.exit(1);
  }
  createServer().listen(config.port, () => console.log(`proj-deck server on http://localhost:${config.port} (repo ${config.repo}, branch ${config.branch}, domains ${config.allowedDomains.join(", ")})`));
}
