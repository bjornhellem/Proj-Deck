// Validates every schema/examples/*.deck.json against schema/deck.schema.json.
import { readdirSync, readFileSync } from "node:fs";
import { makeValidator } from "./schema.mjs";

const validate = makeValidator();
const dir = "schema/examples";
let failed = 0;
for (const f of readdirSync(dir).filter((f) => f.endsWith(".deck.json"))) {
  const ok = validate(JSON.parse(readFileSync(`${dir}/${f}`, "utf8")));
  console.log(`${ok ? "ok  " : "FAIL"} ${f}`);
  if (!ok) {
    failed++;
    for (const e of validate.errors) console.log(`     ${e.instancePath || "/"} ${e.message}`);
  }
}
process.exit(failed ? 1 : 0);
