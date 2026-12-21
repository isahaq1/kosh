/**
 * Phone numbers as Phone compares them: E.164 (`+8801711000001`). Spaces, dashes, dots and brackets are dropped and
 * `00` is a plus; a local number (`01711…`) takes the line's country code (`+880`) in place of its leading zero.
 */
export function phoneKey(
  raw: string | null | undefined,
  countryCode?: string | null,
): string | null {
  let digits = (raw ?? '').replace(/[\s().-]/g, '');
  if (digits.startsWith('00')) digits = `+${digits.slice(2)}`;
  const code = (countryCode ?? '').replace(/[\s-]/g, '');
  if (digits !== '' && !digits.startsWith('+') && /^\+[1-9]\d{0,3}$/.test(code))
    digits = `${code}${digits.replace(/^0/, '')}`;
  return /^\+[1-9]\d{7,14}$/.test(digits) ? digits : null;
}

/** The last nine digits: how stored numbers written in any form are first narrowed down in SQL. */
export function phoneTail(key: string): string {
  return key.replace(/\D/g, '').slice(-9);
}
