import crypto from 'node:crypto';

export function safeHexEqual(expectedHex, receivedHex) {
  if (typeof receivedHex !== 'string' || !/^[a-f0-9]{64}$/i.test(receivedHex)) return false;
  const a = Buffer.from(expectedHex, 'hex');
  const b = Buffer.from(receivedHex, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
export function razorpayCheckoutValid(orderId, paymentId, signature, keySecret) {
  if (!orderId || !paymentId || !keySecret) return false;
  const expected = crypto.createHmac('sha256', keySecret).update(`${orderId}|${paymentId}`).digest('hex');
  return safeHexEqual(expected, signature);
}
export function razorpayWebhookValid(rawBody, signature, webhookSecret) {
  if (!Buffer.isBuffer(rawBody) || !webhookSecret) return false;
  const expected = crypto.createHmac('sha256', webhookSecret).update(rawBody).digest('hex');
  return safeHexEqual(expected, signature);
}
export function toMinor(decimalString, currency) {
  if (typeof decimalString !== 'string' || !/^(?:0|[1-9]\d{0,7})(?:\.\d{1,2})?$/.test(decimalString)) throw new Error('Amount must be a decimal string with up to two decimal places');
  const [whole, fraction = ''] = decimalString.split('.');
  const minor = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
  if (!Number.isSafeInteger(minor) || minor < 100 || minor > 100000000) throw new Error('Amount must be between 1.00 and 1000000.00');
  if (!['INR','USD'].includes(currency)) throw new Error('Unsupported currency');
  return minor;
}
export function fromMinor(amountMinor) {
  return (amountMinor / 100).toFixed(2);
}
