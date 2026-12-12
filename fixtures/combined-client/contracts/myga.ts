// Plain data both sides agree on. No code that runs, no packages.
export const MYGA_PRODUCT_CODES = ["MYGA5", "MYGA7"] as const;
export type MygaProductCode = (typeof MYGA_PRODUCT_CODES)[number];
