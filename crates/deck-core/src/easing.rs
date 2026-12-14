//! Easing curves: map linear progress t ∈ [0, 1] to eased progress.
//! `packages/renderer/src/easing.ts` mirrors these; a test checks they agree.

use crate::model::Easing;

pub fn ease(e: Easing, t: f64) -> f64 {
    let t = t.clamp(0.0, 1.0);
    match e {
        Easing::Linear => t,
        Easing::EaseInQuad => t * t,
        Easing::EaseOutQuad => 1.0 - (1.0 - t) * (1.0 - t),
        Easing::EaseInOutQuad => {
            if t < 0.5 {
                2.0 * t * t
            } else {
                1.0 - (-2.0 * t + 2.0).powi(2) / 2.0
            }
        }
        Easing::EaseInCubic => t * t * t,
        Easing::EaseOutCubic => 1.0 - (1.0 - t).powi(3),
        Easing::EaseInOutCubic => {
            if t < 0.5 {
                4.0 * t * t * t
            } else {
                1.0 - (-2.0 * t + 2.0).powi(3) / 2.0
            }
        }
        // Overshoots slightly past 1 before settling (c1 = 1.70158 is the classic "back" constant).
        Easing::EaseOutBack => {
            let c1 = 1.70158;
            let c3 = c1 + 1.0;
            1.0 + c3 * (t - 1.0).powi(3) + c1 * (t - 1.0).powi(2)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn endpoints_are_fixed() {
        for e in [
            Easing::Linear,
            Easing::EaseInQuad,
            Easing::EaseOutQuad,
            Easing::EaseInOutQuad,
            Easing::EaseInCubic,
            Easing::EaseOutCubic,
            Easing::EaseInOutCubic,
            Easing::EaseOutBack,
        ] {
            assert!(ease(e, 0.0).abs() < 1e-12, "{e:?}");
            assert!((ease(e, 1.0) - 1.0).abs() < 1e-12, "{e:?}");
        }
        assert!(ease(Easing::EaseOutBack, 0.7) > 1.0, "back overshoots");
        assert_eq!(ease(Easing::EaseInOutCubic, 0.5), 0.5);
    }
}
