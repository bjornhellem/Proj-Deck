// Decks stored in a GitHub repository, straight from the browser through the GitHub REST API.
//
// Layout: each deck is a folder, <folder>/<name>/deck.json, with its media in <name>/assets/.
// That keeps everything as plain files Git can diff (a .deck zip is opaque to Git). Bare .json
// and .deck files in the folder can be opened too. Every save is one commit containing only the
// files that changed, and it refuses to overwrite a deck that someone else changed on GitHub
// after it was opened here.
import { DeckDocument, DeckError, readDeckBytes, referencedAssets } from "@deck/core-wasm";
import { Assets } from "@deck/renderer";
import type { EditorStore } from "./store";

export interface GitHubConfig {
  owner: string;
  repo: string;
  branch: string;
  /** Folder in the repo for decks, without leading or trailing slashes; "" is the repo root. */
  folder: string;
  /** Folder for templates (decks people start from), e.g. the company template. */
  templates?: string;
  token: string;
  /** Keep the token after the browser closes (localStorage) rather than for this tab only. */
  remember: boolean;
}

const KEY = "proj-deck/github";
let API = "https://api.github.com";

/**
 * On the company server (packages/server) people sign in with their work email and the server
 * talks to GitHub for them: no tokens or settings in the browser, and commits carry their name.
 */
export interface ServerInfo {
  owner: string;
  repo: string;
  branch: string;
  folder: string;
  templates: string;
  domains: string[];
  user: { email: string; name: string } | null;
}
let server: ServerInfo | null = null;

/** Asks the page's origin whether it's a proj-deck server. Call once at start. */
export async function detectServer(): Promise<ServerInfo | null> {
  try {
    const r = await fetch("/api/config", { credentials: "same-origin" });
    const j = r.ok && r.headers.get("content-type")?.includes("json") ? await r.json() : null;
    if (j?.server) {
      server = j as ServerInfo;
      API = "/api/github";
    }
  } catch {
    /* static hosting or dev server: browser-only GitHub settings */
  }
  return server;
}
export const serverInfo = () => server;

/** Calls the company server's own API (sign-in, profile). */
export async function serverApi<T>(path: string, method = "GET", body?: unknown): Promise<T> {
  const r = await fetch(path, { method, credentials: "same-origin", headers: { "X-Requested-With": "proj-deck", ...(body ? { "Content-Type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error ?? `Error ${r.status}`);
  return j as T;
}
export function setServerUser(user: ServerInfo["user"]): void {
  if (server) server.user = user;
}

export function loadConfig(): GitHubConfig | null {
  if (server) return server.user ? { owner: server.owner, repo: server.repo, branch: server.branch, folder: server.folder, templates: server.templates, token: "", remember: false } : null;
  for (const storage of [sessionStorage, localStorage]) {
    try {
      const raw = storage.getItem(KEY);
      if (raw) return JSON.parse(raw) as GitHubConfig;
    } catch {
      /* storage unavailable or corrupt */
    }
  }
  return null;
}

export function saveConfig(cfg: GitHubConfig | null): void {
  try {
    localStorage.removeItem(KEY);
    sessionStorage.removeItem(KEY);
    if (cfg) (cfg.remember ? localStorage : sessionStorage).setItem(KEY, JSON.stringify(normalise(cfg)));
  } catch {
    /* private mode etc.: settings last until reload */
  }
}

export function normalise(cfg: GitHubConfig): GitHubConfig {
  const clean = (f: string) => f.trim().replace(/^\/+|\/+$/g, "");
  return { ...cfg, owner: cfg.owner.trim(), repo: cfg.repo.trim().replace(/\.git$/, ""), branch: cfg.branch.trim() || "main", folder: clean(cfg.folder), templates: clean(cfg.templates ?? "templates") || "templates", token: cfg.token.trim() };
}

class GitHubError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

async function api<T>(cfg: GitHubConfig, path: string, init: RequestInit & { raw?: boolean } = {}): Promise<T> {
  const res = await fetch(`${API}${path}`, {
    ...init,
    ...(server ? { credentials: "same-origin" as const } : {}),
    headers: {
      Accept: init.raw ? "application/vnd.github.raw+json" : "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      ...(server ? { "X-Requested-With": "proj-deck" } : cfg.token ? { Authorization: `Bearer ${cfg.token}` } : {}),
      ...(init.body ? { "Content-Type": "application/json" } : {}),
    },
  });
  if (server && res.status === 401) {
    setServerUser(null);
    window.dispatchEvent(new Event("proj-deck:signin"));
    throw new GitHubError(401, "You've been signed out. Sign in again and retry.");
  }
  if (!res.ok) {
    let detail = "";
    try {
      detail = ((await res.json()) as { message?: string }).message ?? "";
    } catch {
      /* not JSON */
    }
    const hint = res.status === 401 ? " (check the token)" : res.status === 404 ? " (check owner, repo and branch, and that the token can see the repo)" : res.status === 403 ? " (the token may lack Contents: read and write, or you hit a rate limit)" : "";
    throw new GitHubError(res.status, `GitHub ${res.status}: ${detail || res.statusText}${hint}`);
  }
  return (init.raw ? new Uint8Array(await res.arrayBuffer()) : await res.json()) as T;
}

const repoPath = (cfg: GitHubConfig) => `/repos/${encodeURIComponent(cfg.owner)}/${encodeURIComponent(cfg.repo)}`;
const encPath = (p: string) => p.split("/").map(encodeURIComponent).join("/");
const join = (...parts: string[]) => parts.filter(Boolean).join("/");

/** Checks the settings: the repo is reachable, the branch exists (or the repo is empty), and the token can write. */
export async function testConnection(cfg: GitHubConfig): Promise<string> {
  const repo = await api<{ full_name: string; permissions?: { push?: boolean }; default_branch: string }>(cfg, repoPath(cfg));
  let branchNote = "";
  try {
    await api(cfg, `${repoPath(cfg)}/branches/${encodeURIComponent(cfg.branch)}`);
  } catch (e) {
    if (e instanceof GitHubError && e.status === 404) branchNote = ` Branch "${cfg.branch}" doesn't exist yet (the default is "${repo.default_branch}").`;
    else throw e;
  }
  const write = repo.permissions?.push ? "can read and write" : "can read but NOT write";
  return `Connected to ${repo.full_name}: this token ${write}.${branchNote}`;
}

interface TreeEntry {
  path: string;
  type: "blob" | "tree" | "commit";
  sha: string;
  size?: number;
}

async function headCommit(cfg: GitHubConfig): Promise<{ commit: string; tree: string }> {
  const ref = await api<{ object: { sha: string } }>(cfg, `${repoPath(cfg)}/git/ref/heads/${encPath(cfg.branch)}`);
  const commit = await api<{ tree: { sha: string } }>(cfg, `${repoPath(cfg)}/git/commits/${ref.object.sha}`);
  return { commit: ref.object.sha, tree: commit.tree.sha };
}

async function tree(cfg: GitHubConfig, sha: string): Promise<TreeEntry[]> {
  const t = await api<{ tree: TreeEntry[]; truncated: boolean }>(cfg, `${repoPath(cfg)}/git/trees/${sha}?recursive=1`);
  return t.tree;
}

export interface RemoteDeck {
  /** Name shown in the list (the deck's folder, or the file name). */
  name: string;
  /** Path of deck.json, or of a bare .json / .deck file. */
  path: string;
}

/** Decks in the configured folder: <name>/deck.json folders, plus bare .json and .deck files. */
export async function listDecks(cfg: GitHubConfig, folder = cfg.folder): Promise<RemoteDeck[]> {
  const { tree: sha } = await headCommit(cfg);
  const prefix = folder ? folder + "/" : "";
  const out: RemoteDeck[] = [];
  for (const e of await tree(cfg, sha)) {
    if (e.type !== "blob" || !e.path.startsWith(prefix)) continue;
    const rest = e.path.slice(prefix.length).split("/");
    if (rest.length === 2 && rest[1] === "deck.json") out.push({ name: rest[0], path: e.path });
    else if (rest.length === 1 && /\.(deck|json)$/i.test(rest[0])) out.push({ name: rest[0], path: e.path });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/** Who last changed a deck (its folder or file), and when; null if unknown. */
export async function lastChange(cfg: GitHubConfig, d: RemoteDeck): Promise<{ name: string; date: string } | null> {
  const where = d.path.endsWith("/deck.json") ? d.path.slice(0, -"/deck.json".length) : d.path;
  try {
    const commits = await api<{ commit: { author: { name: string; date: string } } }[]>(cfg, `${repoPath(cfg)}/commits?path=${encodeURIComponent(where)}&sha=${encodeURIComponent(cfg.branch)}&per_page=1`);
    const a = commits[0]?.commit.author;
    return a ? { name: a.name, date: a.date } : null;
  } catch {
    return null;
  }
}

/** Where a deck opened from (or saved to) GitHub lives, and the deck.json blob we last saw there. */
interface Remote {
  cfg: GitHubConfig;
  /** The deck's folder, e.g. "talks/q1-review". */
  dir: string;
  name: string;
  /** Git blob sha of deck.json when opened or last saved; null for a new deck. */
  seen: string | null;
}
// Keyed by document, so opening any other deck (or reloading from disk) forgets the remote.
const remotes = new WeakMap<DeckDocument, Remote>();

export function remoteOf(store: EditorStore): { name: string; where: string } | null {
  const r = remotes.get(store.doc);
  return r ? { name: r.name, where: `${r.cfg.owner}/${r.cfg.repo}/${r.dir}` } : null;
}

/** Opens a deck from GitHub. As a `template`, it opens as a new, untitled deck that isn't linked to the repo. */
export async function openDeck(store: EditorStore, cfg: GitHubConfig, d: RemoteDeck, { template = false } = {}): Promise<boolean> {
  try {
    const { tree: sha } = await headCommit(cfg);
    const entries = await tree(cfg, sha);
    const blob = entries.find((e) => e.path === d.path);
    if (!blob) throw new Error(`${d.path} isn't on ${cfg.branch} any more`);
    const bytes = await api<Uint8Array>(cfg, `${repoPath(cfg)}/contents/${encPath(d.path)}?ref=${encodeURIComponent(cfg.branch)}`, { raw: true });
    const pkg = await readDeckBytes(bytes);
    const doc = DeckDocument.load(pkg.json);
    const dir = d.path.endsWith("/deck.json") ? d.path.slice(0, -"/deck.json".length) : "";
    // A folder deck's media sit next to deck.json; fetch the ones it uses.
    if (dir) {
      const wanted = referencedAssets(doc.deck()).filter((p) => !pkg.assets.has(p) && entries.some((e) => e.path === join(dir, p)));
      const files = await Promise.all(wanted.map((p) => api<Uint8Array>(cfg, `${repoPath(cfg)}/contents/${encPath(join(dir, p))}?ref=${encodeURIComponent(cfg.branch)}`, { raw: true })));
      wanted.forEach((p, i) => pkg.assets.set(p, files[i]));
    }
    // Bare .json / .deck files become a folder deck the first time they're saved.
    const name = dir ? d.name : d.name.replace(/(\.deck)?(\.json|\.deck)$/i, "");
    store.load(doc, template ? "Untitled.deck.json" : `${name} (GitHub)`, null, new Assets(pkg.assets, null));
    if (!template) remotes.set(store.doc, { cfg, dir: dir || join(cfg.folder, slug(name)), name, seen: dir ? blob.sha : null });
    const missing = referencedAssets(doc.deck()).filter((p) => !pkg.assets.has(p));
    if (missing.length) store.showError(`${missing.length} asset file(s) aren't in the repo: ${missing.slice(0, 3).join(", ")}`);
    return true;
  } catch (e) {
    store.showError(`Couldn't open from GitHub: ${e instanceof DeckError || e instanceof Error ? e.message : String(e)}`);
    return false;
  }
}

export function slug(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/ø/g, "o")
      .replace(/æ/g, "ae")
      .replace(/ß/g, "ss")
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 64) || "deck"
  );
}

/** Git's blob id for these bytes, so unchanged files aren't uploaded again. */
async function blobSha(data: Uint8Array): Promise<string> {
  const header = new TextEncoder().encode(`blob ${data.length}\0`);
  const all = new Uint8Array(header.length + data.length);
  all.set(header);
  all.set(data, header.length);
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-1", all));
  return [...hash].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function base64(data: Uint8Array): string {
  let s = "";
  for (let i = 0; i < data.length; i += 0x8000) s += String.fromCharCode(...data.subarray(i, i + 0x8000));
  return btoa(s);
}

/**
 * Saves the deck to GitHub as one commit. `name` is needed the first time (a deck that didn't come
 * from GitHub); later saves go back to the same folder.
 */
export async function saveDeck(store: EditorStore, cfg: GitHubConfig | null, name?: string, message?: string, { template = false } = {}): Promise<boolean> {
  // A template is a separate copy in the templates folder; the open deck keeps saving where it did.
  const known = template ? undefined : remotes.get(store.doc);
  const conf = known?.cfg ?? cfg;
  if (!conf) return store.showError("Set up GitHub first (GitHub… in the toolbar)."), false;
  const remote: Remote = known ?? { cfg: conf, name: name ?? "deck", dir: join(template ? (conf.templates ?? "templates") : conf.folder, slug(name ?? "deck")), seen: null };
  try {
    const json = store.doc.toJson();
    const files = new Map<string, Uint8Array>([["deck.json", new TextEncoder().encode(json)]]);
    for (const p of referencedAssets(store.doc.deck())) {
      const data = store.assets.files.get(p);
      if (data) files.set(p, data);
    }
    let head: { commit: string; tree: string } | null = null;
    try {
      head = await headCommit(conf);
    } catch (e) {
      // An empty repository has no branch yet: the first commit creates it.
      if (!(e instanceof GitHubError && (e.status === 404 || e.status === 409))) throw e;
    }
    const existing = new Map((head ? await tree(conf, head.tree) : []).filter((e) => e.type === "blob" && e.path.startsWith(remote.dir + "/")).map((e) => [e.path, e.sha]));
    const current = existing.get(join(remote.dir, "deck.json")) ?? null;
    if (current !== remote.seen) {
      const what = remote.seen === null ? `There's already a deck at ${remote.dir}` : `${remote.dir} changed on GitHub since you opened it`;
      throw new Error(`${what}. Open it from GitHub again, or save under another name.`);
    }
    const changes: { path: string; mode: "100644"; type: "blob"; sha: string | null }[] = [];
    for (const [p, data] of files) {
      const path = join(remote.dir, p);
      const sha = await blobSha(data);
      if (existing.get(path) === sha) continue;
      const created = await api<{ sha: string }>(conf, `${repoPath(conf)}/git/blobs`, { method: "POST", body: JSON.stringify({ content: base64(data), encoding: "base64" }) });
      changes.push({ path, mode: "100644", type: "blob", sha: created.sha });
    }
    // Media the deck no longer uses are removed from its assets folder.
    for (const path of existing.keys()) if (path.startsWith(join(remote.dir, "assets/")) && !files.has(path.slice(remote.dir.length + 1))) changes.push({ path, mode: "100644", type: "blob", sha: null });
    if (!changes.length) {
      if (!template) store.markSaved();
      store.showNotice("Already up to date on GitHub.");
      return true;
    }
    const newTree = await api<{ sha: string }>(conf, `${repoPath(conf)}/git/trees`, { method: "POST", body: JSON.stringify({ ...(head ? { base_tree: head.tree } : {}), tree: changes }) });
    const commit = await api<{ sha: string }>(conf, `${repoPath(conf)}/git/commits`, {
      method: "POST",
      body: JSON.stringify({ message: message || `${known ? "Update" : "Add"} ${template ? "template" : "presentation"} ${remote.name}`, tree: newTree.sha, parents: head ? [head.commit] : [] }),
    });
    if (head) await api(conf, `${repoPath(conf)}/git/refs/heads/${encPath(conf.branch)}`, { method: "PATCH", body: JSON.stringify({ sha: commit.sha, force: false }) });
    else await api(conf, `${repoPath(conf)}/git/refs`, { method: "POST", body: JSON.stringify({ ref: `refs/heads/${conf.branch}`, sha: commit.sha }) });
    if (template) {
      store.showNotice(`Saved template ${remote.name} to ${conf.owner}/${conf.repo}/${remote.dir}`);
      return true;
    }
    remote.seen = await blobSha(files.get("deck.json")!);
    remotes.set(store.doc, remote);
    store.fileName = `${remote.name} (GitHub)`;
    store.fileHandle = null;
    store.markSaved();
    store.showNotice(`Saved to ${conf.owner}/${conf.repo}/${remote.dir}`);
    return true;
  } catch (e) {
    const msg = e instanceof GitHubError && e.status === 422 ? "the branch moved while saving; try again" : e instanceof Error ? e.message : String(e);
    store.showError(`Save to GitHub failed: ${msg}`);
    return false;
  }
}
