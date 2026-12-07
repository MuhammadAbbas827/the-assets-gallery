// One price format for the whole store: "Rs. 7,900". (Previously some pages printed "Rs 7,900" and others "Rs. 7,900".)
export const formatPKR = value => `Rs. ${Math.round(Number(value) || 0).toLocaleString('en-PK')}`;
// Drop-in for the old Intl.NumberFormat objects that expose .format()
export const currency = { format: formatPKR };

// Whole-number percentage saved, or 0 when there is no real discount. Display only; the server decides what is charged.
export const discountPercent = (price, discountPrice) => (discountPrice && Number(discountPrice) < Number(price)) ? Math.round((1 - Number(discountPrice) / Number(price)) * 100) : 0;
export function saveTag(price, discountPrice) {
  const percent = discountPercent(price, discountPrice);
  if (!percent) return null;
  const tag = document.createElement('span');
  tag.className = 'save-tag';
  tag.textContent = `Save ${percent}%`;
  return tag;
}
