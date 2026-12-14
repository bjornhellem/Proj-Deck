// Shared Ajv setup for the deck schema.
import Ajv2020 from "ajv/dist/2020.js";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const schemaPath = fileURLToPath(new URL("../schema/deck.schema.json", import.meta.url));

export function makeValidator() {
  const ajv = new Ajv2020({ allErrors: true, strict: true, strictRequired: false, strictTypes: false });
  ajv.addKeyword("tsType"); // used only by the TypeScript generator
  return ajv.compile(JSON.parse(readFileSync(schemaPath, "utf8")));
}
