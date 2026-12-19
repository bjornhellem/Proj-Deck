use deck_core::geometry::{aabb, corners};
use deck_core::*;
use serde_json::json;

const DEMO: &str = include_str!("../../../schema/examples/basic.deck.json");

fn demo() -> Engine {
    Engine::load(DEMO).expect("demo loads")
}

fn op(v: serde_json::Value) -> Op {
    serde_json::from_value(v).expect("valid op json")
}

/// Applies `ops` as one batch and checks: undo restores the exact previous
/// document, redo restores the exact result, and the result serialises to
/// something that loads again.
fn check_roundtrip(e: &mut Engine, ops: Vec<Op>) -> Deck {
    let before = e.deck().clone();
    e.apply(ops).expect("ops apply");
    let after = e.deck().clone();
    assert_ne!(before, after, "op should change something");
    e.undo().expect("can undo");
    assert_eq!(e.deck(), &before, "undo restores the document exactly");
    e.redo().expect("can redo");
    assert_eq!(e.deck(), &after, "redo restores the result exactly");
    Engine::load(&e.to_json()).expect("result is a valid deck");
    after
}

fn obj<'a>(d: &'a Deck, slide: &str, id: &str) -> &'a Object {
    fn find<'b>(objs: &'b [Object], id: &str) -> Option<&'b Object> {
        objs.iter().find_map(|o| {
            if o.id == id {
                Some(o)
            } else {
                o.children.as_deref().and_then(|c| find(c, id))
            }
        })
    }
    find(&d.slides.iter().find(|s| s.id == slide).unwrap().objects, id).expect("object exists")
}

#[test]
fn demo_round_trips_through_json() {
    let e = demo();
    let out = e.to_json();
    let again = Engine::load(&out).unwrap();
    assert_eq!(e.deck(), again.deck());
    assert_eq!(out, again.to_json(), "serialisation is stable");
    // Whole numbers are written without ".0", defaults are omitted.
    assert!(out.contains("\"x\": 1000,"));
    assert!(!out.contains(".0,"));
    assert!(!out.contains("\"rotation\": 0"));
}

#[test]
fn slide_ops_roundtrip() {
    let mut e = demo();
    let new_slide: Slide = serde_json::from_value(json!({"id": "s9", "objects": []})).unwrap();
    let d = check_roundtrip(
        &mut e,
        vec![Op::AddSlide {
            slide: new_slide,
            index: Some(1),
        }],
    );
    assert_eq!(d.slides[1].id, "s9");
    check_roundtrip(&mut e, vec![op(json!({"op": "deleteSlide", "id": "s1"}))]);
    let d = check_roundtrip(&mut e, vec![op(json!({"op": "moveSlide", "id": "s3", "index": 0}))]);
    assert_eq!(d.slides[0].id, "s3");
    let d = check_roundtrip(&mut e, vec![op(json!({"op": "duplicateSlide", "id": "s2"}))]);
    let copy = d.slides.iter().position(|s| s.id == "s2-copy").expect("generated id");
    assert_eq!(d.slides[copy].objects, d.slides[copy - 1].objects);
    let d = check_roundtrip(
        &mut e,
        vec![op(
            json!({"op": "updateSlide", "id": "s2", "props": {"background": "#000000", "notes": "hi"}}),
        )],
    );
    assert_eq!(d.slides.iter().find(|s| s.id == "s2").unwrap().notes, "hi");
    // null resets to the default
    let d = check_roundtrip(&mut e, vec![op(json!({"op": "updateSlide", "id": "s2", "props": {"notes": null}}))]);
    assert_eq!(d.slides.iter().find(|s| s.id == "s2").unwrap().notes, "");
    let d = check_roundtrip(
        &mut e,
        vec![op(json!({"op": "setTransition", "slide": "s3", "transition": {"type": "fade"}}))],
    );
    assert_eq!(
        d.slides.iter().find(|s| s.id == "s3").unwrap().transition.as_ref().unwrap().kind,
        TransitionType::Fade
    );
    check_roundtrip(&mut e, vec![op(json!({"op": "setTransition", "slide": "s2", "transition": null}))]);
}

#[test]
fn object_ops_roundtrip() {
    let mut e = demo();
    let d = check_roundtrip(
        &mut e,
        vec![op(json!({"op": "addObject", "slide": "s1", "index": 0,
            "object": {"id": "box", "type": "rect", "x": 1, "y": 2, "w": 3, "h": 4, "fill": "#ff0000"}}))],
    );
    assert_eq!(d.slides[0].objects[0].id, "box");
    check_roundtrip(&mut e, vec![op(json!({"op": "deleteObject", "slide": "s1", "id": "card"}))]);
    let d = check_roundtrip(
        &mut e,
        vec![op(json!({"op": "updateObject", "slide": "s1", "id": "orb",
        "props": {"fill": "#00ff00", "opacity": 0.5, "stroke": "theme.fg", "strokeWidth": 4}}))],
    );
    assert_eq!(obj(&d, "s1", "orb").opacity, 0.5);
    let d = check_roundtrip(
        &mut e,
        vec![op(
            json!({"op": "updateObject", "slide": "s1", "id": "orb", "props": {"fill": null}}),
        )],
    );
    assert_eq!(obj(&d, "s1", "orb").fill, None);
    let d = check_roundtrip(
        &mut e,
        vec![op(json!({"op": "moveObject", "slide": "s1", "id": "orb", "x": 10.5, "y": -20}))],
    );
    assert_eq!((obj(&d, "s1", "orb").x, obj(&d, "s1", "orb").y), (10.5, -20.0));
    let d = check_roundtrip(
        &mut e,
        vec![op(json!({"op": "resizeObject", "slide": "s1", "id": "orb", "w": 50, "h": 60}))],
    );
    assert_eq!((obj(&d, "s1", "orb").w, obj(&d, "s1", "orb").h), (50.0, 60.0));
    let d = check_roundtrip(
        &mut e,
        vec![op(json!({"op": "rotateObject", "slide": "s1", "id": "orb", "rotation": 45}))],
    );
    assert_eq!(obj(&d, "s1", "orb").rotation, 45.0);
    let d = check_roundtrip(
        &mut e,
        vec![op(json!({"op": "reorderObject", "slide": "s1", "id": "title", "index": 0}))],
    );
    assert_eq!(d.slides[0].objects[0].id, "title");
    let d = check_roundtrip(
        &mut e,
        vec![op(json!({"op": "setText", "slide": "s1", "id": "title",
        "text": [{"runs": [{"text": "New"}]}, {"align": "center", "runs": [{"text": "lines", "color": "theme.accent"}]}]}))],
    );
    assert_eq!(obj(&d, "s1", "title").text.as_ref().unwrap().len(), 2);
    let d = check_roundtrip(
        &mut e,
        vec![op(json!({"op": "setAnimation", "slide": "s1", "id": "title", "slot": "exit",
        "animation": {"type": "fade", "duration": 0.3}}))],
    );
    assert!(obj(&d, "s1", "title").exit.is_some());
    check_roundtrip(
        &mut e,
        vec![op(
            json!({"op": "setAnimation", "slide": "s1", "id": "orb", "slot": "enter", "animation": null}),
        )],
    );
}

#[test]
fn theme_ops_roundtrip_and_protect_references() {
    let mut e = demo();
    let mut theme = e.deck().theme.clone();
    theme.colors.insert("accent", "#123456");
    check_roundtrip(&mut e, vec![Op::SetTheme { theme: theme.clone() }]);
    // Removing a colour that's still used is refused.
    let mut broken = theme.clone();
    broken.colors.0.retain(|(k, _)| k != "accent");
    let err = e.apply(vec![Op::SetTheme { theme: broken }]).unwrap_err();
    assert_eq!(err.code, ErrorCode::InvalidValue);
    assert_eq!(e.deck().theme, theme);
}

#[test]
fn group_and_ungroup_roundtrip_and_keep_positions() {
    let mut e = demo();
    let before = e.deck().clone();
    let card_before = corners(obj(&before, "s2", "card"));
    let d = check_roundtrip(
        &mut e,
        vec![op(
            json!({"op": "groupObjects", "slide": "s2", "ids": ["star", "card"], "groupId": "g"}),
        )],
    );
    let g = obj(&d, "s2", "g");
    // Group box = union of members' rotated bounds; members keep z order (card below star).
    let expect = aabb(obj(&before, "s2", "card")).union(&aabb(obj(&before, "s2", "star")));
    assert_eq!((g.x, g.y, g.w, g.h), (expect.x, expect.y, expect.w, expect.h));
    let ch: Vec<_> = g.children.as_ref().unwrap().iter().map(|c| c.id.as_str()).collect();
    assert_eq!(ch, ["card", "star"]);
    // Group sits where the topmost member was (star was index 2 → now 1, after card's removal).
    assert_eq!(d.slides[1].objects.iter().position(|o| o.id == "g"), Some(1));

    // Rotate and resize the group, then ungroup: the card keeps its on-screen corners.
    let d = check_roundtrip(
        &mut e,
        vec![op(json!({"op": "rotateObject", "slide": "s2", "id": "g", "rotation": 30}))],
    );
    let g = obj(&d, "s2", "g").clone();
    let d = check_roundtrip(&mut e, vec![op(json!({"op": "ungroupObjects", "slide": "s2", "id": "g"}))]);
    let card = obj(&d, "s2", "card");
    assert!((card.rotation - (30.0 - 4.0)).abs() < 1e-9);
    // Expected corners: original corners rotated 30° about the group centre.
    let (gcx, gcy) = (g.x + g.w / 2.0, g.y + g.h / 2.0);
    for (a, b) in corners(card).iter().zip(card_before) {
        let (ex, ey) = geometry::rotate_point(b.0, b.1, gcx, gcy, 30.0);
        assert!((a.0 - ex).abs() < 1e-6 && (a.1 - ey).abs() < 1e-6, "{a:?} vs {:?}", (ex, ey));
    }
}

#[test]
fn resizing_a_group_scales_children() {
    let mut e = demo();
    e.apply(vec![op(
        json!({"op": "groupObjects", "slide": "s1", "ids": ["card", "title"], "groupId": "g"}),
    )])
    .unwrap();
    let g = obj(e.deck(), "s1", "g").clone();
    let d = check_roundtrip(
        &mut e,
        vec![op(
            json!({"op": "resizeObject", "slide": "s1", "id": "g", "w": g.w * 2.0, "h": g.h}),
        )],
    );
    let card0 = &g.children.as_ref().unwrap()[0];
    let card1 = obj(&d, "s1", "card");
    assert_eq!(card1.w, card0.w * 2.0);
    assert_eq!(card1.x, card0.x * 2.0);
}

#[test]
fn objects_inside_groups_are_addressable() {
    let mut e = demo();
    e.apply(vec![op(
        json!({"op": "groupObjects", "slide": "s1", "ids": ["card", "title"], "groupId": "g"}),
    )])
    .unwrap();
    check_roundtrip(
        &mut e,
        vec![op(json!({"op": "moveObject", "slide": "s1", "id": "card", "x": 0, "y": 0}))],
    );
    check_roundtrip(
        &mut e,
        vec![op(json!({"op": "addObject", "slide": "s1", "parent": "g", "index": 0,
            "object": {"id": "inner", "type": "ellipse", "x": 0, "y": 0, "w": 10, "h": 10}}))],
    );
    check_roundtrip(&mut e, vec![op(json!({"op": "deleteObject", "slide": "s1", "id": "card"}))]);
    check_roundtrip(
        &mut e,
        vec![op(
            json!({"op": "groupObjects", "slide": "s1", "ids": ["inner", "title"], "groupId": "g2"}),
        )],
    );
}

#[test]
fn invalid_ops_return_errors_and_leave_the_document_alone() {
    let mut e = demo();
    let before = e.deck().clone();
    let cases = [
        (
            json!({"op": "moveObject", "slide": "nope", "id": "orb", "x": 0, "y": 0}),
            ErrorCode::NotFound,
        ),
        (
            json!({"op": "moveObject", "slide": "s1", "id": "nope", "x": 0, "y": 0}),
            ErrorCode::NotFound,
        ),
        (
            json!({"op": "updateObject", "slide": "s1", "id": "orb", "props": {"opacity": 2}}),
            ErrorCode::InvalidValue,
        ),
        (
            json!({"op": "updateObject", "slide": "s1", "id": "orb", "props": {"fill": "red"}}),
            ErrorCode::InvalidValue,
        ),
        (
            json!({"op": "updateObject", "slide": "s1", "id": "orb", "props": {"fill": "theme.nope"}}),
            ErrorCode::InvalidValue,
        ),
        (
            json!({"op": "updateObject", "slide": "s1", "id": "orb", "props": {"radius": 3}}),
            ErrorCode::InvalidValue,
        ),
        (
            json!({"op": "updateObject", "slide": "s1", "id": "orb", "props": {"id": "x"}}),
            ErrorCode::InvalidValue,
        ),
        (
            json!({"op": "updateObject", "slide": "s1", "id": "orb", "props": {"x": null}}),
            ErrorCode::InvalidValue,
        ),
        (
            json!({"op": "updateObject", "slide": "s1", "id": "orb", "props": {"wat": 1}}),
            ErrorCode::InvalidValue,
        ),
        (
            json!({"op": "addObject", "slide": "s1", "object": {"id": "orb", "type": "rect", "x": 0, "y": 0, "w": 1, "h": 1}}),
            ErrorCode::DuplicateId,
        ),
        (
            json!({"op": "addObject", "slide": "s1", "object": {"id": "p", "type": "path", "x": 0, "y": 0, "w": 1, "h": 1}}),
            ErrorCode::InvalidValue,
        ),
        (
            json!({"op": "addObject", "slide": "s1", "index": 99, "object": {"id": "q", "type": "rect", "x": 0, "y": 0, "w": 1, "h": 1}}),
            ErrorCode::InvalidValue,
        ),
        (
            json!({"op": "addObject", "slide": "s1", "parent": "orb", "object": {"id": "q", "type": "rect", "x": 0, "y": 0, "w": 1, "h": 1}}),
            ErrorCode::InvalidValue,
        ),
        (
            json!({"op": "resizeObject", "slide": "s1", "id": "orb", "w": -1, "h": 1}),
            ErrorCode::InvalidValue,
        ),
        (
            json!({"op": "rotateObject", "slide": "s1", "id": "orb", "rotation": 99999}),
            ErrorCode::InvalidValue,
        ),
        (
            json!({"op": "reorderObject", "slide": "s1", "id": "orb", "index": 4}),
            ErrorCode::InvalidValue,
        ),
        (
            json!({"op": "groupObjects", "slide": "s1", "ids": ["orb"]}),
            ErrorCode::InvalidValue,
        ),
        (
            json!({"op": "groupObjects", "slide": "s1", "ids": ["orb", "card"], "groupId": "title"}),
            ErrorCode::DuplicateId,
        ),
        (json!({"op": "ungroupObjects", "slide": "s1", "id": "orb"}), ErrorCode::InvalidValue),
        (
            json!({"op": "setText", "slide": "s1", "id": "orb", "text": []}),
            ErrorCode::InvalidValue,
        ),
        (
            json!({"op": "setText", "slide": "s1", "id": "title", "text": [{"runs": [{"text": "a", "weight": 450}]}]}),
            ErrorCode::InvalidValue,
        ),
        (json!({"op": "moveSlide", "id": "s1", "index": 3}), ErrorCode::InvalidValue),
        (json!({"op": "duplicateSlide", "id": "s1", "newId": "s2"}), ErrorCode::DuplicateId),
        (
            json!({"op": "updateSlide", "id": "s1", "props": {"id": "zz"}}),
            ErrorCode::InvalidValue,
        ),
        (
            json!({"op": "setTransition", "slide": "s1", "transition": {"type": "fade", "duration": 0}}),
            ErrorCode::InvalidValue,
        ),
        (
            json!({"op": "setAnimation", "slide": "s1", "id": "orb", "slot": "enter", "animation": {"type": "pop", "delay": -1}}),
            ErrorCode::InvalidValue,
        ),
    ];
    for (json, code) in cases {
        let err = e.apply(vec![op(json.clone())]).expect_err(&format!("should fail: {json}"));
        assert_eq!(err.code, code, "{json}: {err}");
        assert_eq!(err.op_index, Some(0));
        assert_eq!(e.deck(), &before, "document untouched after {json}");
    }
    assert!(!e.can_undo());
}

#[test]
fn parse_errors_are_structured() {
    let mut e = demo();
    let err = e
        .apply_json(r#"[{"op":"moveObject","slide":"s1","id":"orb","x":1,"y":2,"z":3}]"#)
        .unwrap_err();
    assert_eq!(err.code, ErrorCode::Parse);
    let err = e
        .apply_json(r#"[{"op":"rotateObject","slide":"s1","id":"orb","rotation":1}, {"op":"fly"}]"#)
        .unwrap_err();
    assert_eq!(err.op_index, Some(1));
    assert_eq!(e.rev(), 0, "nothing applied when parsing fails");
    assert!(Engine::load("{}").is_err());
    let err = Engine::load(&DEMO.replace("\"title\", \"type\"", "\"orb\", \"type\""))
        .err()
        .unwrap();
    assert_eq!(err.code, ErrorCode::DuplicateId);
}

#[test]
fn last_slide_and_last_group_child_are_protected() {
    let mut e = demo();
    e.apply_json(r#"[{"op":"deleteSlide","id":"s1"},{"op":"deleteSlide","id":"s2"}]"#)
        .unwrap();
    let err = e.apply_json(r#"{"op":"deleteSlide","id":"s3"}"#).unwrap_err();
    assert_eq!(err.code, ErrorCode::InvalidOp);

    let mut e = demo();
    e.apply_json(
        r#"[{"op":"groupObjects","slide":"s1","ids":["card","title"],"groupId":"g"},{"op":"deleteObject","slide":"s1","id":"card"}]"#,
    )
    .unwrap();
    let err = e.apply_json(r#"{"op":"deleteObject","slide":"s1","id":"title"}"#).unwrap_err();
    assert_eq!(err.code, ErrorCode::InvalidOp);
}

#[test]
fn batches_are_atomic_and_one_undo_step() {
    let mut e = demo();
    let before = e.deck().clone();
    let err = e
        .apply_json(
            r#"[{"op":"moveObject","slide":"s1","id":"orb","x":1,"y":1},
                {"op":"deleteObject","slide":"s1","id":"card"},
                {"op":"moveObject","slide":"s1","id":"card","x":1,"y":1}]"#,
        )
        .unwrap_err();
    assert_eq!(err.op_index, Some(2));
    assert_eq!(e.deck(), &before, "earlier ops in the failed batch were rolled back");

    let cs = e
        .apply_json(r#"[{"op":"moveObject","slide":"s1","id":"orb","x":1,"y":1},{"op":"deleteObject","slide":"s1","id":"card"}]"#)
        .unwrap();
    assert_eq!(cs.dirty.slides, vec!["s1"]);
    e.undo().unwrap();
    assert_eq!(e.deck(), &before);
    assert!(!e.can_undo());
}

#[test]
fn transactions_coalesce_drags() {
    let mut e = demo();
    let before = e.deck().clone();
    e.begin();
    for i in 0..100 {
        let f = i as f64;
        e.apply_json(&format!(
            r#"[{{"op":"moveObject","slide":"s1","id":"orb","x":{f},"y":{f}}},{{"op":"moveObject","slide":"s1","id":"card","x":{f},"y":0}}]"#
        ))
        .unwrap();
    }
    e.commit();
    let after = e.deck().clone();
    assert_eq!(obj(&after, "s1", "orb").x, 99.0);
    e.undo().unwrap();
    assert_eq!(e.deck(), &before, "one undo reverts the whole drag");
    assert!(!e.can_undo());
    e.redo().unwrap();
    assert_eq!(e.deck(), &after);

    // Cancel reverts without leaving an undo step.
    e.begin();
    e.apply_json(r#"{"op":"rotateObject","slide":"s1","id":"orb","rotation":10}"#)
        .unwrap();
    e.cancel();
    assert_eq!(e.deck(), &after);
    e.undo().unwrap();
    assert_eq!(e.deck(), &before);
}

#[test]
fn new_edit_clears_redo() {
    let mut e = demo();
    e.apply_json(r#"{"op":"rotateObject","slide":"s1","id":"orb","rotation":10}"#)
        .unwrap();
    e.undo().unwrap();
    assert!(e.can_redo());
    e.apply_json(r#"{"op":"rotateObject","slide":"s1","id":"orb","rotation":20}"#)
        .unwrap();
    assert!(!e.can_redo());
}

#[test]
fn ops_serialise_back_to_the_documented_json() {
    let o = op(json!({"op": "duplicateSlide", "id": "s1"}));
    assert_eq!(serde_json::to_value(&o).unwrap(), json!({"op": "duplicateSlide", "id": "s1"}));
    let mut e = demo();
    let cs = e.apply(vec![o]).unwrap();
    // The normalised op has the generated id and index, so replaying it is deterministic.
    assert_eq!(
        serde_json::to_value(&cs.ops[0]).unwrap(),
        json!({"op": "duplicateSlide", "id": "s1", "newId": "s1-copy", "index": 1})
    );
}

/// Applies a long pseudo-random sequence of ops (including invalid ones),
/// then undoes everything and checks we're back to the start.
#[test]
fn random_edit_sequences_undo_to_the_original() {
    let mut seed: u64 = 0x5eed;
    let mut rnd = move |n: usize| {
        // xorshift64*
        seed ^= seed >> 12;
        seed ^= seed << 25;
        seed ^= seed >> 27;
        (seed.wrapping_mul(0x2545F4914F6CDD1D) >> 33) as usize % n.max(1)
    };
    for _round in 0..20 {
        let mut e = demo();
        let original = e.deck().clone();
        let mut snapshots = vec![original.clone()];
        let mut next = 0;
        for _ in 0..60 {
            let d = e.deck();
            let s = &d.slides[rnd(d.slides.len())];
            let sid = s.id.clone();
            let ids: Vec<String> = s.objects.iter().map(|o| o.id.clone()).collect();
            let pick = |r: usize| ids.get(r).cloned().unwrap_or_else(|| "missing".into());
            let a = pick(rnd(ids.len() + 1));
            let b = pick(rnd(ids.len() + 1));
            next += 1;
            let v = match rnd(14) {
                0 => json!({"op": "moveObject", "slide": sid, "id": a, "x": rnd(1600) as f64 + 0.5, "y": rnd(900)}),
                1 => json!({"op": "resizeObject", "slide": sid, "id": a, "w": rnd(500), "h": rnd(500)}),
                2 => json!({"op": "rotateObject", "slide": sid, "id": a, "rotation": rnd(720) as f64 - 360.0}),
                3 => json!({"op": "reorderObject", "slide": sid, "id": a, "index": rnd(ids.len() + 1)}),
                4 => json!({"op": "deleteObject", "slide": sid, "id": a}),
                5 => json!({"op": "addObject", "slide": sid, "index": rnd(ids.len() + 2),
                        "object": {"id": format!("n{next}"), "type": "rect", "x": 0, "y": 0, "w": 10, "h": 10}}),
                6 => json!({"op": "groupObjects", "slide": sid, "ids": [a, b]}),
                7 => json!({"op": "ungroupObjects", "slide": sid, "id": a}),
                8 => json!({"op": "updateObject", "slide": sid, "id": a, "props": {"opacity": rnd(3) as f64 / 2.0}}),
                9 => json!({"op": "duplicateSlide", "id": sid}),
                10 => json!({"op": "deleteSlide", "id": sid}),
                11 => json!({"op": "moveSlide", "id": sid, "index": rnd(4)}),
                12 => json!({"op": "setTransition", "slide": sid, "transition": {"type": "morph"}}),
                _ => json!({"op": "setAnimation", "slide": sid, "id": a, "slot": "enter", "animation": {"type": "fade"}}),
            };
            let o: Op = serde_json::from_value(v).unwrap();
            let before = e.deck().clone();
            match e.apply(vec![o]) {
                Ok(_) => {
                    snapshots.push(e.deck().clone());
                    Engine::load(&e.to_json()).expect("document stays valid");
                }
                Err(_) => assert_eq!(e.deck(), &before),
            }
        }
        // Undo step by step, checking each intermediate state.
        snapshots.pop();
        while e.can_undo() {
            e.undo().unwrap();
            assert_eq!(e.deck(), &snapshots.pop().unwrap());
        }
        assert_eq!(e.deck(), &original);
    }
}

#[test]
fn tree_navigation_fields_roundtrip() {
    let mut e = demo();
    let d = check_roundtrip(
        &mut e,
        vec![op(
            json!({"op": "updateSlide", "id": "s2", "props": {"parent": "s1", "agenda": true}}),
        )],
    );
    let s2 = d.slides.iter().find(|s| s.id == "s2").unwrap();
    assert_eq!(s2.parent.as_deref(), Some("s1"));
    assert!(s2.agenda);
    // Saved only when set.
    assert!(e.to_json().contains("\"parent\""));
    let d = check_roundtrip(
        &mut e,
        vec![op(
            json!({"op": "updateSlide", "id": "s2", "props": {"parent": null, "agenda": null}}),
        )],
    );
    assert!(d.slides.iter().find(|s| s.id == "s2").unwrap().parent.is_none());
    assert!(!e.to_json().contains("\"agenda\""));
    // A slide can't sit under itself; a parent that doesn't exist is allowed (it presents as top level).
    assert!(e
        .apply(vec![op(json!({"op": "updateSlide", "id": "s2", "props": {"parent": "s2"}}))])
        .is_err());
    e.apply(vec![op(json!({"op": "updateSlide", "id": "s2", "props": {"parent": "gone"}}))])
        .expect("dangling parent is fine");
    // Deleting a parent leaves its children valid.
    e.apply(vec![op(json!({"op": "updateSlide", "id": "s2", "props": {"parent": "s1"}}))])
        .unwrap();
    e.apply(vec![op(json!({"op": "deleteSlide", "id": "s1"}))])
        .expect("children of a deleted slide stay valid");
}

#[test]
fn sound_and_ambient_roundtrip_and_validate() {
    let mut e = demo();
    let d = check_roundtrip(
        &mut e,
        vec![op(json!({"op": "updateSlide", "id": "s1", "props": {
            "sound": {"src": "assets/intro.mp3", "loop": true, "volume": 0.5},
            "ambient": {"type": "drift", "color": "theme.accent", "count": 10}
        }}))],
    );
    let s1 = d.slides.iter().find(|s| s.id == "s1").unwrap();
    assert!(s1.sound.as_ref().unwrap().looping);
    assert_eq!(s1.ambient.as_ref().unwrap().count, Some(10));
    assert!(e.to_json().contains("\"loop\":true") || e.to_json().contains("\"loop\": true"));
    for bad in [
        json!({"sound": {"src": ""}}),
        json!({"sound": {"src": "a.mp3", "volume": 2}}),
        json!({"ambient": {"type": "drift", "count": 0}}),
        json!({"ambient": {"type": "drift", "color": "theme.nope"}}),
        json!({"ambient": {"type": "sparkle"}}),
    ] {
        let r = e.apply(vec![op(json!({"op": "updateSlide", "id": "s1", "props": bad.clone()}))]);
        assert!(r.is_err(), "should fail: {bad}");
    }
}

#[test]
fn set_navigation_roundtrips() {
    let mut e = demo();
    let d = check_roundtrip(&mut e, vec![op(json!({"op": "setNavigation", "navigation": "classic"}))]);
    assert_eq!(d.navigation, Some(Navigation::Classic));
    assert!(e.to_json().contains("classic"));
    let d = check_roundtrip(&mut e, vec![op(json!({"op": "setNavigation", "navigation": null}))]);
    assert_eq!(d.navigation, None);
    assert!(serde_json::from_value::<Op>(json!({"op": "setNavigation", "navigation": "spiral"})).is_err());
}

#[test]
fn tables_roundtrip_and_validate() {
    let mut e = demo();
    let table = json!({"id": "tbl", "type": "table", "x": 100, "y": 100, "w": 800, "h": 300,
        "rows": [["Metric", "Q1"], ["Revenue", "12,4"]], "source": "assets/sales.csv", "fontSize": 30});
    let d = check_roundtrip(&mut e, vec![op(json!({"op": "addObject", "slide": "s1", "object": table}))]);
    assert_eq!(obj(&d, "s1", "tbl").rows.as_ref().unwrap()[1][1], "12,4");
    let d = check_roundtrip(
        &mut e,
        vec![op(
            json!({"op": "updateObject", "slide": "s1", "id": "tbl", "props": {"rows": [["A"], ["B"], ["C"]], "header": false}}),
        )],
    );
    assert_eq!(obj(&d, "s1", "tbl").rows.as_ref().unwrap().len(), 3);
    for bad in [
        json!({"rows": []}),
        json!({"src": "x.png"}),
        json!({"fontSize": 0}),
        json!({"textColor": "theme.nope"}),
    ] {
        let r = e.apply(vec![op(
            json!({"op": "updateObject", "slide": "s1", "id": "tbl", "props": bad.clone()}),
        )]);
        assert!(r.is_err(), "should fail: {bad}");
    }

}
