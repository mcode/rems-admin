// An 11-digit NDC pads the short labeler, product or package segment with a zero.
export function ndcQueryValues(code: string): string[] {
  const values = new Set([code]);
  const raw = code.trim();
  const [labeler, product, packageCode] = raw.split('-');
  const formatted =
    /^(\d{4}-\d{4}-\d{2}|\d{5}-\d{3}-\d{2}|\d{5}-\d{4}-\d{1}|\d{5}-\d{4}-\d{2})$/.test(raw);
  const padded = formatted
    ? labeler.padStart(5, '0') + product.padStart(4, '0') + packageCode.padStart(2, '0')
    : raw;
  if (/^\d{11}$/.test(padded)) {
    const labeler = padded.slice(0, 5);
    const product = padded.slice(5, 9);
    const packageCode = padded.slice(9);
    values.add(padded);
    values.add(`${labeler}-${product}-${packageCode}`);
    if (labeler.startsWith('0')) values.add(`${labeler.slice(1)}-${product}-${packageCode}`);
    if (product.startsWith('0')) values.add(`${labeler}-${product.slice(1)}-${packageCode}`);
    if (packageCode.startsWith('0')) values.add(`${labeler}-${product}-${packageCode.slice(1)}`);
  }
  return [...values];
}
