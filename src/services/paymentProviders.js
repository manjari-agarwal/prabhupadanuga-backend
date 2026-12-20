import { env } from '../config/env.js';
import { fromMinor } from './paymentCrypto.js';

export class ProviderError extends Error {
  constructor(message, statusCode = 502) { super(message); this.statusCode = statusCode; }
}
async function gatewayFetch(url, options = {}) {
  let response;
  try {
    response = await fetch(url, { ...options, signal: AbortSignal.timeout(15000) });
  } catch {
    throw new ProviderError('Payment gateway is not reachable; check provider dashboard before retrying.');
  }
  let result;
  try { result = await response.json(); } catch { throw new ProviderError('Unexpected response from payment gateway'); }
  if (!response.ok) throw new ProviderError(`Payment gateway request failed (HTTP ${response.status})`, response.status === 401 || response.status === 403 ? 502 : 502);
  return result;
}
export function razorpayEnabled() { return Boolean(env.RAZORPAY_KEY_ID && env.RAZORPAY_KEY_SECRET && env.RAZORPAY_WEBHOOK_SECRET); }
export function paypalEnabled() { return Boolean(env.PAYPAL_CLIENT_ID && env.PAYPAL_CLIENT_SECRET && env.PAYPAL_RETURN_URL && env.PAYPAL_CANCEL_URL && env.PAYPAL_WEBHOOK_ID); }
export async function razorpayApi(path, method = 'GET', body) {
  if (!razorpayEnabled()) throw new ProviderError('Razorpay API and webhook credentials are not configured', 503);
  return gatewayFetch(`https://api.razorpay.com/v1${path}`, {
    method, headers: { Authorization: `Basic ${Buffer.from(`${env.RAZORPAY_KEY_ID}:${env.RAZORPAY_KEY_SECRET}`).toString('base64')}`, 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  });
}
const paypalBase = () => env.PAYPAL_MODE === 'live' ? 'https://api-m.paypal.com' : 'https://api-m.sandbox.paypal.com';
async function paypalAccessToken() {
  if (!paypalEnabled()) throw new ProviderError('PayPal REST credentials / callback URLs / webhook ID are not configured', 503);
  const result = await gatewayFetch(`${paypalBase()}/v1/oauth2/token`, {
    method: 'POST',
    headers: { Authorization: `Basic ${Buffer.from(`${env.PAYPAL_CLIENT_ID}:${env.PAYPAL_CLIENT_SECRET}`).toString('base64')}`, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: 'grant_type=client_credentials'
  });
  if (!result.access_token) throw new ProviderError('No access token returned by PayPal');
  return result.access_token;
}
export async function paypalApi(path, method = 'GET', body, requestId) {
  const token = await paypalAccessToken();
  return gatewayFetch(`${paypalBase()}${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...(requestId ? { 'PayPal-Request-Id': requestId } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  });
}
export async function createPaypalOrder(payment) {
  return paypalApi('/v2/checkout/orders', 'POST', {
    intent: 'CAPTURE',
    purchase_units: [{ reference_id: payment.receipt, custom_id: String(payment._id), amount: { currency_code: 'USD', value: fromMinor(payment.amountMinor) }, description: 'Prabhupadaanuga voluntary donation' }],
    payment_source: { paypal: { experience_context: { return_url: env.PAYPAL_RETURN_URL, cancel_url: env.PAYPAL_CANCEL_URL, user_action: 'PAY_NOW' } } }
  }, payment.receipt);
}
export async function verifyPaypalWebhook(headers, event) {
  const required = ['paypal-auth-algo','paypal-cert-url','paypal-transmission-id','paypal-transmission-sig','paypal-transmission-time'];
  if (required.some(key => typeof headers[key] !== 'string' || !headers[key])) return false;
  const result = await paypalApi('/v1/notifications/verify-webhook-signature', 'POST', {
    auth_algo: headers['paypal-auth-algo'], cert_url: headers['paypal-cert-url'], transmission_id: headers['paypal-transmission-id'], transmission_sig: headers['paypal-transmission-sig'], transmission_time: headers['paypal-transmission-time'], webhook_id: env.PAYPAL_WEBHOOK_ID, webhook_event: event
  });
  return result.verification_status === 'SUCCESS';
}
