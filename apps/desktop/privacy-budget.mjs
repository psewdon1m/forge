const mebibyte = 1024 * 1024;

export const documentLimits = Object.freeze({
  pages: 128,
  stagedBytes: 128 * mebibyte,
  officeStagedBytes: 32 * mebibyte,
  previewBytes: 24 * mebibyte,
});

export const rasterScanLimits = Object.freeze({ itemLimit: 20_000_000, totalLimit: 128_000_000 });
export const legacyPdfPixelLimits = Object.freeze({ itemLimit: 80_000_000, totalLimit: 80_000_000 });
export const verifiedRasterOutputLimits = Object.freeze({ itemLimit: 128 * mebibyte, totalLimit: 512 * mebibyte });

export class BatchBudget {
  #itemLimit;
  #remaining;

  constructor({ itemLimit, totalLimit }) {
    this.#itemLimit = itemLimit;
    this.#remaining = totalLimit;
  }

  get remaining() { return this.#remaining; }
  get nextLimit() { return Math.min(this.#remaining, this.#itemLimit); }

  charge(amount) {
    if (!Number.isSafeInteger(amount) || amount <= 0 || amount > this.nextLimit) return false;
    this.#remaining -= amount;
    return true;
  }
}
