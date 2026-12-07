use crate::{Error, Result};

pub(in crate::project) struct BatchReadBudget {
    file_limit: u64,
    remaining: u64,
}

impl BatchReadBudget {
    pub(in crate::project) fn new(file_limit: u64, batch_limit: u64) -> Self {
        Self {
            file_limit,
            remaining: batch_limit,
        }
    }

    pub(in crate::project) fn next_limit(&self) -> u64 {
        self.file_limit.min(self.remaining)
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
        let mut budget = BatchReadBudget::new(6, 10);
        assert_eq!(budget.next_limit(), 6);
        assert!(matches!(budget.charge(7), Err(Error::Limit)));
        budget.charge(6).unwrap();
        assert_eq!(budget.next_limit(), 4);
        assert!(matches!(budget.charge(5), Err(Error::Limit)));
        assert_eq!(budget.next_limit(), 4);
        budget.charge(4).unwrap();
        assert!(!budget.allows(1));
    }
}
