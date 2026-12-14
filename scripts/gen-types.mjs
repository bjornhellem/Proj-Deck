// Generates TypeScript types for the deck format from schema/deck.schema.json.
// Usage: node scripts/gen-types.mjs [--check]   (--check fails if the file is stale)
import { compile } from "json-schema-to-typescript";
import { readFileSync, writeFileSync, existsSync } from "node:fs";

const schema = JSON.parse(readFileSync("schema/deck.schema.json", "utf8"));
const out = "packages/core-wasm/src/deck-types.ts";
const ts = await compile(schema, "Deck", {
  bannerComment: "/* Generated from schema/deck.schema.json by scripts/gen-types.mjs. Do not edit. */",
  additionalProperties: false,
  unreachableDefinitions: true,
  style: { printWidth: 120 },
});
if (process.argv.includes("--check")) {
  if (!existsSync(out) || readFileSync(out, "utf8") !== ts) {
    console.error(`${out} is out of date; run pnpm gen:types`);
    process.exit(1);
  }
} else {
  writeFileSync(out, ts);
  console.log(`wrote ${out}`);
}
