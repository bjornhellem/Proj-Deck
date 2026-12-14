// Packs a deck.json and the assets it references (relative to it) into a .deck zip.
// Usage: node scripts/pack-deck.mjs schema/examples/demo.deck.json out/demo.deck
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { packDeck, referencedAssets } from "../packages/core-wasm/src/deckfile.ts";

const [input, output] = process.argv.slice(2);
if (!input || !output) {
  console.error("usage: node scripts/pack-deck.mjs <deck.json> <out.deck>");
  process.exit(2);
}
const json = readFileSync(input, "utf8");
const assets = new Map();
for (const path of referencedAssets(JSON.parse(json))) assets.set(path, readFileSync(join(dirname(input), path)));
const bytes = await packDeck(json, assets);
mkdirSync(dirname(output), { recursive: true });
writeFileSync(output, bytes);
console.log(`wrote ${output} (${bytes.length} bytes, ${assets.size} assets)`);
