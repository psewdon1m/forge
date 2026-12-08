use serde::Serialize;

use super::{Error, RedactionRegion, Result, digest};

const MAX_SIDE: u32 = 1600;
const QUIET_ZONE: f64 = 4.0;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct QrReview {
    findings: Vec<QrFinding>,
    blocking: bool,
    downsampled: bool,
    limited: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct QrFinding {
    mask: RedactionRegion,
    requires_full_mask: bool,
}

struct Candidate {
    symbol: RedactionRegion,
    mask: RedactionRegion,
    payload_digest: Option<String>,
}

impl QrReview {
    pub(super) fn require_complete(&self) -> Result<()> {
        if self.limited {
            return Err(Error::Link(
                "REDACTION_QR_LIMIT",
                "This page exceeds the QR review limit",
            ));
        }
        if self.blocking {
            return Err(Error::Link(
                "REDACTION_QR_INCOMPLETE",
                "Cover the entire QR code and its quiet zone, including matching codes shown on this page",
            ));
        }
        Ok(())
    }
}

fn intersects(a: RedactionRegion, b: RedactionRegion) -> bool {
    a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1
}

fn covered(target: RedactionRegion, masks: &[RedactionRegion]) -> bool {
    let mut scanlines = vec![target.y0];
    for mask in masks.iter().filter(|mask| intersects(target, **mask)) {
        scanlines.extend(
            [mask.y0, mask.y1]
                .into_iter()
                .filter(|y| (target.y0..target.y1).contains(y)),
        );
    }
    scanlines.sort_unstable();
    scanlines.dedup();
    scanlines.into_iter().all(|y| {
        let mut end = target.x0;
        for mask in masks.iter().filter(|mask| (mask.y0..mask.y1).contains(&y)) {
            if mask.x0 > end {
                break;
            }
            end = end.max(mask.x1);
            if end >= target.x1 {
                return true;
            }
        }
        false
    })
}

fn projected_box(
    grid: &quircs::Grid,
    padding: f64,
    width: u32,
    height: u32,
    scale: [f64; 2],
) -> Option<RedactionRegion> {
    let c = grid.c;
    let lo = -padding;
    let hi = f64::from(grid.grid_size) + padding;
    let mut bounds = [
        f64::INFINITY,
        f64::INFINITY,
        f64::NEG_INFINITY,
        f64::NEG_INFINITY,
    ];
    for (u, v) in [(lo, lo), (hi, lo), (hi, hi), (lo, hi)] {
        let denominator = 1.0 + c[6] * u + c[7] * v;
        if !denominator.is_finite() || denominator <= 0.001 {
            return None;
        }
        let x = scale[0] * (c[0] * u + c[1] * v + c[2]) / denominator;
        let y = scale[1] * (c[3] * u + c[4] * v + c[5]) / denominator;
        if !x.is_finite() || !y.is_finite() {
            return None;
        }
        bounds = [
            bounds[0].min(x),
            bounds[1].min(y),
            bounds[2].max(x),
            bounds[3].max(y),
        ];
    }
    let region = RedactionRegion {
        x0: (bounds[0] - scale[0]).floor().clamp(0.0, f64::from(width)) as u32,
        y0: (bounds[1] - scale[1]).floor().clamp(0.0, f64::from(height)) as u32,
        x1: (bounds[2] + scale[0]).ceil().clamp(0.0, f64::from(width)) as u32,
        y1: (bounds[3] + scale[1]).ceil().clamp(0.0, f64::from(height)) as u32,
    };
    (region.x0 < region.x1 && region.y0 < region.y1).then_some(region)
}

pub(super) fn inspect(rgb: &[u8], width: u32, height: u32, masks: &[RedactionRegion]) -> QrReview {
    let long = width.max(height).max(MAX_SIDE);
    let scan_size = |side| (u64::from(side) * u64::from(MAX_SIDE) / u64::from(long)).max(1) as u32;
    let scan_width = scan_size(width);
    let scan_height = scan_size(height);
    let scale = [
        f64::from(width) / f64::from(scan_width),
        f64::from(height) / f64::from(scan_height),
    ];
    let mut luma = Vec::with_capacity(scan_width as usize * scan_height as usize);
    for row in 0..scan_height {
        for col in 0..scan_width {
            let x = ((f64::from(col) + 0.5) * scale[0]) as usize;
            let y = ((f64::from(row) + 0.5) * scale[1]) as usize;
            let index = (y * width as usize + x) * 3;
            let [r, g, b] = [rgb[index], rgb[index + 1], rgb[index + 2]].map(u32::from);
            luma.push(((77 * r + 150 * g + 29 * b) >> 8) as u8);
        }
    }

    let mut detected: Vec<Candidate> = Vec::new();
    let mut reader = quircs::Quirc::default();
    let mut limited = false;
    for _ in 0..2 {
        let codes: Vec<_> = reader
            .identify(scan_width as usize, scan_height as usize, &luma)
            .collect();
        limited |= reader.num_capstones() >= 32 || reader.num_regions() >= 65_534;
        for (code, grid) in codes.into_iter().zip(&reader.grids) {
            let Some(symbol) = projected_box(grid, 0.0, width, height, scale) else {
                limited = true;
                continue;
            };
            let mask =
                projected_box(grid, QUIET_ZONE, width, height, scale).unwrap_or(RedactionRegion {
                    x0: 0,
                    y0: 0,
                    x1: width,
                    y1: height,
                });
            let payload_digest = code
                .ok()
                .and_then(|code| code.decode().ok())
                .map(|code| digest(&code.payload));
            if detected.iter().any(|item| item.symbol == symbol) {
                continue;
            }
            detected.push(Candidate {
                symbol,
                mask,
                payload_digest,
            });
        }
        for pixel in &mut luma {
            *pixel = 255 - *pixel;
        }
    }
    detected.sort_unstable_by_key(|item| (item.mask.y0, item.mask.x0));
    let mut masks = masks.to_vec();
    masks.sort_unstable_by_key(|mask| mask.x0);
    let touched: Vec<_> = detected
        .iter()
        .filter(|item| masks.iter().any(|mask| intersects(item.symbol, *mask)))
        .collect();
    let findings: Vec<_> = detected
        .iter()
        .map(|item| QrFinding {
            mask: item.mask,
            requires_full_mask: touched.iter().any(|other| {
                std::ptr::eq(item, *other)
                    || item
                        .payload_digest
                        .as_ref()
                        .is_some_and(|payload| other.payload_digest.as_ref() == Some(payload))
            }) && !covered(item.mask, &masks),
        })
        .collect();
    QrReview {
        blocking: limited || findings.iter().any(|item| item.requires_full_mask),
        findings,
        downsampled: scan_width != width || scan_height != height,
        limited,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quiet_zone_requires_coverage_in_both_dimensions() {
        let qr = RedactionRegion {
            x0: 10,
            y0: 10,
            x1: 30,
            y1: 30,
        };
        let left = RedactionRegion { x1: 20, ..qr };
        let right = RedactionRegion { x0: 20, ..qr };
        assert!(!covered(qr, &[left]));
        assert!(!covered(qr, &[left, RedactionRegion { x0: 21, ..right }]));
        assert!(!covered(qr, &[left, RedactionRegion { y1: 29, ..right }]));
        assert!(covered(qr, &[left, right]));
    }
}
