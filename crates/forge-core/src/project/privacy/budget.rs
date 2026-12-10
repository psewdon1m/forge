use crate::{Error, Result};

pub(in crate::project) const MAX_CANONICAL_PAGES: u32 = 128;
pub(in crate::project) const MAX_CANONICAL_PAGE_PIXELS: u64 = 20_000_000;
pub(in crate::project) const MAX_CANONICAL_PREVIEW_BYTES: usize = 24 * 1024 * 1024;
const MAX_RASTER_SCAN_PIXELS: u64 = 128_000_000;

pub(in crate::project) struct BatchBudget {
    item_limit: u64,
    remaining: u64,
}

impl BatchBudget {
    pub(in crate::project) fn new(item_limit: u64, batch_limit: u64) -> Self {
        Self {
            item_limit,
            remaining: batch_limit,
        }
    }

    pub(in crate::project) fn raster_scan() -> Self {
        Self::new(MAX_CANONICAL_PAGE_PIXELS, MAX_RASTER_SCAN_PIXELS)
    }

    pub(in crate::project) fn next_limit(&self) -> u64 {
        self.item_limit.min(self.remaining)
    }

    pub(in crate::project) fn allows(&self, size: u64) -> bool {
        size <= self.next_limit()
    }

    pub(in crate::project) fn charge(&mut self, size: u64) -> Result<()> {
        if !self.allows(size) {
            return Err(Error::Limit);
        }
        self.remaining -= size;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn individual_limit_and_remaining_batch_limit_are_both_enforced() {
        let mut budget = BatchBudget::new(6, 10);
        assert_eq!(budget.next_limit(), 6);
        assert!(matches!(budget.charge(7), Err(Error::Limit)));
        budget.charge(6).unwrap();
        assert_eq!(budget.next_limit(), 4);
        assert!(matches!(budget.charge(5), Err(Error::Limit)));
        assert_eq!(budget.next_limit(), 4);
        budget.charge(4).unwrap();
        assert!(!budget.allows(1));
    }

    #[test]
    fn canonical_scan_keeps_the_page_and_total_pixel_caps() {
        let mut budget = BatchBudget::raster_scan();
        assert!(budget.charge(MAX_CANONICAL_PAGE_PIXELS + 1).is_err());
        for _ in 0..6 {
            budget.charge(MAX_CANONICAL_PAGE_PIXELS).unwrap();
        }
        assert_eq!(budget.next_limit(), 8_000_000);
        assert!(budget.charge(8_000_001).is_err());
        budget.charge(8_000_000).unwrap();
        assert_eq!(budget.next_limit(), 0);
    }
}
