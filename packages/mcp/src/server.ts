// deck-mcp: an MCP server (stdio) for one deck file, plus a small localhost
// HTTP endpoint the editor uses to show the agent's edits live.
//
// Usage: deck-mcp <path/to/talk.deck | deck.json> [--http <port> | --no-http]
import { watch } from "node:fs";
import { createServer, type Server } from "node:http";
import { basename, dirname } from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { DeckError, type Op } from "@deck/core-wasm";
import { FORMAT_DOC, GUIDE, INSTRUCTIONS, OPERATIONS_DOC } from "./guide";
import { DeckSession } from "./session";

const log = (...a: unknown[]) => console.error("[deck-mcp]", ...a);

const slideRef = z
  .union([z.string(), z.number().int().positive()])
  .describe('Slide id (e.g. "s2") or 1-based slide number');

/** Text result helper. */
const text = (t: string, isError = false) => ({ content: [{ type: "text" as const, text: t }], ...(isError ? { isError: true } : {}) });

function errorText(e: unknown): string {
  if (e instanceof DeckError) {
    return JSON.stringify({ error: { code: e.code, message: e.message, opIndex: e.opIndex, path: e.path } }, null, 2) +
      "\nNothing was changed. Fix the op and send the whole batch again.";
  }
  return String(e instanceof Error ? e.message : e);
}

/** Mentions ids the core generated (duplicateSlide without newId, groupObjects without groupId). */
function generatedIds(sent: Record<string, unknown>[], applied: Op[]): string {
  const notes = applied.flatMap((o, i) => {
    if (o.op === "duplicateSlide" && !sent[i]?.newId) return [`duplicateSlide of ${o.id} created slide "${o.newId}"`];
    if (o.op === "groupObjects" && !sent[i]?.groupId) return [`groupObjects created group "${o.groupId}"`];
    return [];
  });
  return notes.length ? `\nGenerated ids: ${notes.join("; ")}.` : "";
}

export function createDeckServer(session: DeckSession, opts: { liveUrl?: string } = {}): McpServer {
  const server = new McpServer({ name: "deck", version: "0.1.0" }, { instructions: INSTRUCTIONS });
  const fresh = async () => void (await session.refresh());

  server.registerTool(
    "get_deck",
    {
      title: "Get deck",
      description: "The whole deck as JSON (size, theme, slides with all objects), plus a one-line summary.",
      inputSchema: {},
      annotations: { readOnlyHint: true },
    },
    async () => {
      await fresh();
      const d = session.doc.deck();
      const head = `File: ${session.path} (rev ${session.rev}) · ${d.size.w}×${d.size.h} · ${d.slides.length} slide(s): ${d.slides.map((s, i) => `${i + 1}:${s.id}${s.transition ? `(${s.transition.type})` : ""}`).join(" ")}${opts.liveUrl ? `\nLive view: ${opts.liveUrl}` : ""}`;
      return text(`${head}\n\n${session.doc.toJson()}`);
    },
  );

  server.registerTool(
    "get_slide",
    { title: "Get slide", description: "One slide as JSON.", inputSchema: { slide: slideRef }, annotations: { readOnlyHint: true } },
    async ({ slide }) => {
      await fresh();
      try {
        return text(JSON.stringify(session.slide(slide), null, 2));
      } catch (e) {
        return text(errorText(e), true);
      }
    },
  );

  server.registerTool(
    "list_objects",
    {
      title: "List objects",
      description: "A compact list of a slide's objects (id, type, box [x,y,w,h], and fill / text / src / animations where set), back to front.",
      inputSchema: { slide: slideRef },
      annotations: { readOnlyHint: true },
    },
    async ({ slide }) => {
      await fresh();
      try {
        const s = session.slide(slide);
        const rows = session.listObjects(slide).map((r) => JSON.stringify(r));
        return text(`Slide ${s.id}${s.transition ? ` (arrives by ${s.transition.type})` : ""}, ${rows.length} object(s):\n${rows.join("\n")}`);
      } catch (e) {
        return text(errorText(e), true);
      }
    },
  );

  server.registerTool(
    "apply_ops",
    {
      title: "Apply operations",
      description:
        "Apply a batch of operations to the deck, atomically (all or nothing), and save the file. " +
        "Each op is an object with an \"op\" field: addSlide, deleteSlide, moveSlide, duplicateSlide, updateSlide, addObject, deleteObject, " +
        "updateObject (partial props; null resets), moveObject, resizeObject, rotateObject, reorderObject, groupObjects, ungroupObjects, setText, " +
        "setTheme, setNavigation, setTransition, setAnimation. Objects are addressed by slide id + object id. Example: " +
        '[{"op":"addObject","slide":"s1","object":{"id":"orb","type":"ellipse","x":1000,"y":150,"w":600,"h":600,"fill":"theme.accent"}},' +
        '{"op":"duplicateSlide","id":"s1","newId":"s2"},{"op":"setTransition","slide":"s2","transition":{"type":"morph"}},' +
        '{"op":"moveObject","slide":"s2","id":"orb","x":100,"y":300}]. ' +
        "On error nothing changes and the result says which op failed and why. Call get_guide for the full reference.",
      inputSchema: { ops: z.array(z.record(z.string(), z.unknown())).min(1).describe("Operations, applied in order") },
    },
    async ({ ops }) => {
      try {
        const cs = await session.apply(ops as unknown as Op[]);
        const d = session.doc.deck();
        return text(
          `Applied ${ops.length} op(s); saved (rev ${session.rev}). Changed slides: ${cs.slides.join(", ") || "none"}. ` +
            `Deck now has ${d.slides.length} slide(s): ${d.slides.map((s) => s.id).join(", ")}.` +
            generatedIds(ops, cs.ops ?? []),
        );
      } catch (e) {
        return text(errorText(e), true);
      }
    },
  );

  server.registerTool(
    "render_slide_png",
    {
      title: "Render slide",
      description: "Render a slide to a PNG image so you can check the result. Videos show their poster, embeds their fallback image.",
      inputSchema: { slide: slideRef, scale: z.number().min(0.1).max(2).optional().describe("Image scale relative to slide units (default 0.5: 1600×900 → 800×450)") },
      annotations: { readOnlyHint: true },
    },
    async ({ slide, scale }) => {
      await fresh();
      try {
        const s = session.slide(slide);
        const png = await session.renderPng(slide, scale ?? 0.5);
        const i = session.doc.deck().slides.indexOf(s);
        return {
          content: [
            { type: "image" as const, data: Buffer.from(png).toString("base64"), mimeType: "image/png" },
            { type: "text" as const, text: `Slide ${i + 1} (${s.id})${s.transition ? `, arrives by ${s.transition.type}` : ""}.` },
          ],
        };
      } catch (e) {
        return text(errorText(e), true);
      }
    },
  );

  server.registerTool(
    "undo",
    { title: "Undo", description: "Undo the last apply_ops batch (this session only) and save.", inputSchema: {} },
    async () => text((await session.undo()) ? `Undone; saved (rev ${session.rev}).` : "Nothing to undo."),
  );

  server.registerTool(
    "add_asset",
    {
      title: "Add asset",
      description: "Copy a local image or video file into the deck. Returns its src (e.g. \"assets/photo.jpg\") for image/video objects.",
      inputSchema: { path: z.string().describe("Absolute path of the file to copy"), name: z.string().optional().describe("File name to use inside the deck") },
    },
    async ({ path, name }) => {
      try {
        const src = session.addAsset(path, name);
        return text(`Added as "${src}". Use it as the src of an image or video object (it is saved with the next apply_ops).`);
      } catch (e) {
        return text(errorText(e), true);
      }
    },
  );

  server.registerTool(
    "get_guide",
    {
      title: "Guide",
      description: "How to edit decks: model, the morph workflow, text, animations, and the full format and operations reference.",
      inputSchema: {},
      annotations: { readOnlyHint: true },
    },
    async () => text(`${GUIDE}\n\n---\n\n${OPERATIONS_DOC}\n\n---\n\n${FORMAT_DOC}`),
  );

  const doc = (name: string, uri: string, description: string, body: () => string, mimeType = "text/markdown") =>
    server.registerResource(name, uri, { description, mimeType }, async (u) => ({ contents: [{ uri: u.href, mimeType, text: body() }] }));
  doc("guide", "deck://guide", "Quick guide for editing decks", () => GUIDE);
  doc("format", "deck://format", "The deck/0.1 file format", () => FORMAT_DOC);
  doc("operations", "deck://operations", "All operations, with examples", () => OPERATIONS_DOC);
  doc("deck", "deck://current", "The current deck JSON", () => session.doc.toJson(), "application/json");

  return server;
}

// --------------------------------------------------------------- live HTTP

const LOCAL_ORIGIN = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/;

/**
 * Localhost-only HTTP endpoint for the editor's live view:
 *   GET /deck    the file's current bytes (ETag = revision)
 *   GET /events  server-sent events: "change" with {rev} on every change
 * Only pages served from localhost may read it (CORS).
 */
export function startLiveServer(session: DeckSession, port: number): Promise<{ server: Server; port: number }> {
  const clients = new Set<import("node:http").ServerResponse>();
  session.onChange((rev) => clients.forEach((c) => c.write(`event: change\ndata: ${JSON.stringify({ rev })}\n\n`)));
  const server = createServer(async (req, res) => {
    const origin = req.headers.origin;
    if (origin && LOCAL_ORIGIN.test(origin)) res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
    if (req.method === "OPTIONS") {
      // CORS preflight (the editor sends If-None-Match).
      res.writeHead(204, { "Access-Control-Allow-Methods": "GET", "Access-Control-Allow-Headers": "If-None-Match, If-Modified-Since", "Access-Control-Max-Age": "600" });
      return res.end();
    }
    const url = new URL(req.url ?? "/", "http://localhost");
    if (url.pathname === "/deck") {
      await session.refresh();
      if (req.headers["if-none-match"] === `"${session.rev}"`) {
        res.writeHead(304, { ETag: `"${session.rev}"`, "Access-Control-Expose-Headers": "ETag" });
        return res.end();
      }
      res.writeHead(200, {
        "Content-Type": session.kind === "deck" ? "application/zip" : "application/json",
        "Cache-Control": "no-store",
        ETag: `"${session.rev}"`,
        "Access-Control-Expose-Headers": "ETag",
      });
      res.end(session.fileBytes());
    } else if (url.pathname === "/events") {
      res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store", Connection: "keep-alive" });
      res.write(`event: change\ndata: ${JSON.stringify({ rev: session.rev })}\n\n`);
      clients.add(res);
      const ping = setInterval(() => res.write(": ping\n\n"), 25_000);
      req.on("close", () => {
        clearInterval(ping);
        clients.delete(res);
      });
    } else if (url.pathname === "/") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ file: session.path, rev: session.rev, deck: "/deck", events: "/events" }));
    } else {
      res.writeHead(404).end();
    }
  });
  return new Promise((ok, fail) => {
    let p = port;
    server.on("error", (e: NodeJS.ErrnoException) => {
      // Port taken (e.g. another deck-mcp): try the next few.
      if (e.code === "EADDRINUSE" && p < port + 10) server.listen(++p, "127.0.0.1");
      else fail(e);
    });
    server.listen(p, "127.0.0.1", () => ok({ server, port: p }));
  });
}

// ---------------------------------------------------------------------- CLI

async function main() {
  const args = process.argv.slice(2);
  const file = args.find((a) => !a.startsWith("--"));
  if (!file) {
    console.error("usage: deck-mcp <talk.deck | deck.json> [--http <port> | --no-http] [--editor <url>]");
    process.exit(2);
  }
  const flag = (n: string) => {
    const i = args.indexOf(n);
    return i >= 0 ? args[i + 1] : undefined;
  };
  const session = await DeckSession.open(file);
  log(`editing ${session.path}`);

  // Pick up edits made by others (e.g. the editor saving the same file).
  let timer: NodeJS.Timeout | undefined;
  watch(dirname(session.path), (_e, name) => {
    if (name && basename(String(name)) !== basename(session.path)) return;
    clearTimeout(timer);
    timer = setTimeout(() => void session.refresh().then((changed) => changed && log(`reloaded after an external change (rev ${session.rev})`)), 150);
  });

  let liveUrl: string | undefined;
  if (!args.includes("--no-http")) {
    const { port } = await startLiveServer(session, Number(flag("--http") ?? 4310));
    const editor = flag("--editor") ?? "http://localhost:5173/";
    liveUrl = `${editor}?deck=${encodeURIComponent(`http://127.0.0.1:${port}/deck`)}`;
    log(`live view: ${liveUrl}`);
  }
  await createDeckServer(session, { liveUrl }).connect(new StdioServerTransport());
}

// Run as a CLI unless imported (tests import createDeckServer).
if (process.argv[1] && /server\.(js|ts)$/.test(process.argv[1])) void main().catch((e) => {
  console.error(e);
  process.exit(1);
});
