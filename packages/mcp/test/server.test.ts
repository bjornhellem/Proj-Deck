import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createDeckServer, startLiveServer } from "../src/server";
import { DeckSession } from "../src/session";

async function connect(file: string) {
  const session = await DeckSession.open(file);
  const [a, b] = InMemoryTransport.createLinkedPair();
  await createDeckServer(session).connect(a);
  const client = new Client({ name: "test", version: "0" });
  await client.connect(b);
  const call = async (name: string, args: Record<string, unknown> = {}) => (await client.callTool({ name, arguments: args })) as any;
  return { session, client, call };
}

describe("MCP server", () => {
  it("exposes the tools and resources", async () => {
    const { client } = await connect(join(mkdtempSync(join(tmpdir(), "mcp-")), "a.deck"));
    expect((await client.listTools()).tools.map((t) => t.name).sort()).toEqual(
      ["add_asset", "apply_ops", "get_deck", "get_guide", "get_slide", "list_objects", "render_slide_png", "undo"],
    );
    expect((await client.listResources()).resources.map((r) => r.uri)).toContain("deck://guide");
    expect(client.getInstructions()).toMatch(/apply_ops/);
    const guide = await client.readResource({ uri: "deck://operations" });
    expect((guide.contents[0] as any).text).toMatch(/duplicateSlide/);
  });

  it("builds a three-slide morph deck the way an agent would", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mcp-"));
    const { call } = await connect(join(dir, "talk.deck"));
    let r = await call("apply_ops", {
      ops: [
        { op: "addObject", slide: "s1", object: { id: "orb", type: "ellipse", x: 1000, y: 150, w: 600, h: 600, fill: "theme.accent" } },
        { op: "addObject", slide: "s1", object: { id: "title", type: "text", x: 120, y: 300, w: 800, h: 160, text: [{ runs: [{ text: "Hello", size: 110, weight: 700 }] }] } },
        { op: "duplicateSlide", id: "s1" },
        { op: "setTransition", slide: "s1-copy", transition: { type: "morph" } },
        { op: "moveObject", slide: "s1-copy", id: "orb", x: 100, y: 500 },
      ],
    });
    expect(r.isError).toBeFalsy();
    expect(r.content[0].text).toMatch(/created slide "s1-copy"/);
    // A mistake is reported with the failing op, and nothing changes.
    r = await call("apply_ops", { ops: [{ op: "updateObject", slide: "s1", id: "orb", props: { fill: "pink" } }] });
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toMatch(/"opIndex": 0/);
    expect(r.content[0].text).toMatch(/not a colour/);
    r = await call("apply_ops", { ops: [{ op: "duplicateSlide", id: "s1-copy", newId: "s3" }, { op: "resizeObject", slide: "s3", id: "orb", w: 200, h: 200 }] });
    expect(r.isError).toBeFalsy();

    const list = await call("list_objects", { slide: 2 });
    expect(list.content[0].text).toMatch(/arrives by morph/);
    expect(list.content[0].text).toMatch(/"id":"orb","type":"ellipse","box":\[100,500,600,600\]/);
    const deck = await call("get_deck");
    expect(deck.content[0].text).toMatch(/3 slide\(s\): 1:s1 2:s1-copy\(morph\) 3:s3\(morph\)/);
    const png = await call("render_slide_png", { slide: "s3", scale: 0.25 });
    expect(png.content[0]).toMatchObject({ type: "image", mimeType: "image/png" });
    expect(Buffer.from(png.content[0].data, "base64").subarray(1, 4).toString()).toBe("PNG");
    expect((await call("render_slide_png", { slide: "s9" })).isError).toBe(true);

    const undo = await call("undo");
    expect(undo.content[0].text).toMatch(/Undone/);
    expect((await call("get_deck")).content[0].text).toMatch(/2 slide\(s\)/);
  });

  it("serves the file and change events to the editor (localhost only)", async () => {
    const { session, call } = await connect(join(mkdtempSync(join(tmpdir(), "mcp-")), "live.deck.json"));
    const { server, port } = await startLiveServer(session, 43300);
    try {
      const res = await fetch(`http://127.0.0.1:${port}/deck`, { headers: { Origin: "http://localhost:5173" } });
      expect(res.headers.get("access-control-allow-origin")).toBe("http://localhost:5173");
      expect(JSON.parse(await res.text()).format).toBe("deck/0.1");
      const pre = await fetch(`http://127.0.0.1:${port}/deck`, { method: "OPTIONS", headers: { Origin: "http://localhost:5173", "Access-Control-Request-Headers": "if-none-match" } });
      expect(pre.status).toBe(204);
      expect(pre.headers.get("access-control-allow-headers")).toMatch(/If-None-Match/);
      const again = await fetch(`http://127.0.0.1:${port}/deck`, { headers: { "If-None-Match": res.headers.get("etag")! } });
      expect(again.status).toBe(304);
      const foreign = await fetch(`http://127.0.0.1:${port}/deck`, { headers: { Origin: "https://evil.example" } });
      expect(foreign.headers.get("access-control-allow-origin")).toBe(null);

      // Read the event stream while an agent applies ops.
      const ctrl = new AbortController();
      const stream = await fetch(`http://127.0.0.1:${port}/events`, { signal: ctrl.signal });
      const reader = stream.body!.getReader();
      const events: string[] = [];
      const reading = (async () => {
        const dec = new TextDecoder();
        for (;;) {
          const { value, done } = await reader.read();
          if (done) return;
          events.push(dec.decode(value));
          if (events.join("").split("event: change").length > 2) return;
        }
      })();
      await call("apply_ops", { ops: [{ op: "addSlide", slide: { id: "s2", objects: [] } }] });
      await reading;
      ctrl.abort();
      expect(events.join("")).toMatch(new RegExp(`data: \\{"rev":${session.rev}\\}`));
      expect(JSON.parse(readFileSync(session.path, "utf8")).slides).toHaveLength(2);
    } finally {
      server.closeAllConnections();
      server.close();
    }
  });
});
