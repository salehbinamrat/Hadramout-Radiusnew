export const voucherPageSizes = [50, 100, 200, 500, 1000] as const;
export const isVoucherPageSize = (value: number) => voucherPageSizes.some(size => size === value);
export const voucherPageSize = (value?: number) => value && isVoucherPageSize(value) ? value : 100;
