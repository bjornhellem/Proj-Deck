//! Keeps docs/OPERATIONS.md honest: every JSON example of an op must parse,
//! and applying them in order to the demo deck must succeed.
use deck_core::{Engine, Op};

const OPS_MD: &str = include_str!("../../../docs/OPERATIONS.md");
const DEMO: &str = include_str!("../../../schema/examples/basic.deck.json");

fn json_blocks(md: &str) -> Vec<String> {
    md.split("```json")
        .skip(1)
        .map(|b| b.split("```").next().unwrap().to_string())
        .collect()
}

#[test]
fn every_documented_op_parses_and_applies() {
    let mut e = Engine::load(DEMO).unwrap();
    let mut n = 0;
    for block in json_blocks(OPS_MD) {
        let v: serde_json::Value = serde_json::from_str(&block).unwrap_or_else(|err| panic!("bad JSON in OPERATIONS.md: {err}\n{block}"));
        if v.get("op").is_none() {
            continue; // change sets and errors
        }
        let op: Op = serde_json::from_value(v).unwrap_or_else(|err| panic!("example doesn't parse as an op: {err}\n{block}"));
        e.apply(vec![op])
            .unwrap_or_else(|err| panic!("example fails on the demo deck: {err}\n{block}"));
        n += 1;
    }
    assert_eq!(n, 18, "expected one example per op");
}
