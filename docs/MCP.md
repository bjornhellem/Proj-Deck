# AI interface: the `deck-mcp` server

`packages/mcp` is an [MCP](https://modelcontextprotocol.io) server that gives an AI agent (Claude, or any MCP client) one deck file to work on. The agent reads the deck, changes it with the same operations the editor uses, renders slides to PNG to check its work, and every change is saved to the file immediately. Open the editor's live view to watch.

## Setup

```sh
pnpm install
pnpm build:wasm      # the Rust core
pnpm build:mcp       # packages/mcp/dist/server.js
```

The server takes the deck file as its argument. The file can be a `.deck` package or a bare `deck.json`, and it's created (with one empty slide) if it doesn't exist.

**Claude Code**

```sh
claude mcp add deck -- node /path/to/proj-deck/packages/mcp/dist/server.js /path/to/talk.deck
```

**Claude Desktop** (`claude_desktop_config.json`)

```json
{
  "mcpServers": {
    "deck": {
      "command": "node",
      "args": ["/path/to/proj-deck/packages/mcp/dist/server.js", "/path/to/talk.deck"]
    }
  }
}
```

Use absolute paths. The server must run from inside the repo checkout: it loads the core WASM, CanvasKit and fonts from the repo's packages.

## Watching an agent edit

1. Start the editor: `pnpm dev`.
2. Open **http://localhost:5173/?deck=http%3A%2F%2F127.0.0.1%3A4310%2Fdeck**. The server also prints this URL on stderr, and includes it in the `get_deck` result, so the agent can give it to you.

The server runs a small HTTP endpoint on `127.0.0.1:4310` (or the next free port), next to the MCP stdio connection:
- `GET /deck` returns the file's current bytes, with the revision as ETag;
- `GET /events` is a server-sent-events stream with a `change` event after every save.

Only pages served from `localhost` / `127.0.0.1` may read it (CORS). The editor reloads on every change, keeping your current slide, selection and zoom. If you have unsaved edits of your own, it asks before replacing them. Options: `--http <port>`, `--no-http`, `--editor <url>` (where the printed live-view link points).

The editor also live-reloads any deck opened from a URL (by polling with `If-None-Match`) and any file opened through the browser's file picker (by polling its modification time). Edits from either side reach the other through the file, but there is no merging: the last writer wins, and the editor asks before discarding your unsaved changes.

## Tools

| Tool | What it does |
|---|---|
| `get_guide` | How to edit decks (model, morph workflow, text, animations) plus the full [format](FORMAT.md) and [operations](OPERATIONS.md) reference. The server's instructions tell agents to read it first. |
| `get_deck` | A summary line (file, size, slides and their transitions, live-view URL) and the whole deck JSON. |
| `get_slide` | One slide's JSON. Slides are referenced by id (`"s2"`) or 1-based number (`2`). |
| `list_objects` | A compact list of a slide's objects: id, type, box, and fill / text / src / animations where set. |
| `apply_ops` | Applies a batch of [operations](OPERATIONS.md) atomically and saves. On error nothing changes and the result names the failing op (`opIndex`), the reason and the path, so the agent can fix and resend. Ids the server generated (e.g. `duplicateSlide` without `newId`) are reported. |
| `render_slide_png` | Renders a slide to PNG with the same renderer as the editor (default 800×450). Videos show their poster, embeds their fallback image. |
| `undo` | Undoes the last `apply_ops` batch of this session. |
| `add_asset` | Copies a local image or video into the deck and returns its `src`. |

Resources: `deck://guide`, `deck://format`, `deck://operations`, `deck://current`.

## How an agent builds a morph deck

The guide teaches the fastest path:
1. Build slide 1.
2. `duplicateSlide` (the copy keeps every object id).
3. On the copy, move, resize and recolour the objects, then set `{"type": "morph"}` as its transition.
4. Repeat for the next slides, and check each one with `render_slide_png`.

`e2e/m4.spec.ts` plays exactly this conversation against the real server for the request "Make a three-slide deck introducing Project Tide, with morph transitions". It includes one mistaken op and its correction, renders, a conflicting local edit in the editor, and presenting the result.

## Notes

- The server re-reads the file before every request, so edits saved by the editor (or anything else) are picked up.
- Undo history belongs to the server process and is lost when it restarts; the file itself is always the source of truth.
