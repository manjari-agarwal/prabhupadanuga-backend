import crypto from 'node:crypto';
import DonationPayment from '../models/DonationPayment.js';
import PaymentWebhookEvent from '../models/PaymentWebhookEvent.js';
import { env } from '../config/env.js';
import { success } from '../utils/apiResponse.js';
import { fromMinor, toMinor, razorpayCheckoutValid, razorpayWebhookValid } from '../services/paymentCrypto.js';
import { razorpayApi, razorpayEnabled, paypalApi, paypalEnabled, createPaypalOrder, verifyPaypalWebhook, ProviderError } from '../services/paymentProviders.js';

const paypalMeUrl = 'https://www.paypal.com/paypalme/LOVEKRSNA';
const paypalQrUrl = 'https://prabhupadajanmabhumi.org/assets/paypal-qr-BwWTLe3I.png';
const replyError = (res, message, code = 400) => res.status(code).json({ success: false, statusCode: code, message, data: null });
const serialize = p => ({ id: String(p.id || p._id), provider: p.provider, mode: p.mode, requestId: p.requestId, amount: fromMinor(p.amountMinor), currency: p.currency, status: p.status, source: p.source, receipt: p.receipt, providerOrderId: p.providerOrderId || null, providerPaymentId: p.providerPaymentId || null, paidAt: p.paidAt || null, createdAt: p.createdAt });
const isOwner = (p, user) => String(p.user) === String(user._id);

export function methods(req, res) {
  return success(res, {
    razorpay: { available: razorpayEnabled(), currency: 'INR', keyId: razorpayEnabled() ? env.RAZORPAY_KEY_ID : null, flow: 'create_order_then_checkout_then_verify' },
    paypal: { apiAvailable: paypalEnabled(), apiCurrency: 'USD', mode: env.PAYPAL_MODE, paypalMeUrl, qrUrl: paypalQrUrl, paypalMeVerification: 'not_available', note: 'PayPal.Me redirect cannot confirm a completed payment in this app' }
  });
}

async function createOrGet(req, provider, mode, currency) {
  const { requestId, amount, source } = req.body;
  let amountMinor;
  try { amountMinor = toMinor(amount, currency); } catch (e) { throw new ProviderError(e.message, 422); }
  let p = await DonationPayment.findOne({ user: req.user._id, provider, requestId });
  if (p) {
    if (p.mode !== mode || p.amountMinor !== amountMinor || p.currency !== currency || p.source !== source) {
      throw new ProviderError('requestId was already used for a different donation', 409);
    }
    return { p, existing: true };
  }
  try {
    p = await DonationPayment.create({ user: req.user._id, requestId, provider, mode, currency, amountMinor, source, receipt: `PPA${crypto.randomUUID().replace(/-/g, '').slice(0, 24)}` });
    return { p, existing: false };
  } catch (e) {
    if (e.code !== 11000) throw e;
    p = await DonationPayment.findOne({ user: req.user._id, provider, requestId });
    if (!p || p.mode !== mode || p.amountMinor !== amountMinor || p.currency !== currency || p.source !== source) throw new ProviderError('Duplicate or conflicting requestId', 409);
    return { p, existing: true };
  }
}

export async function createRazorpayOrder(req, res) {
  if (!razorpayEnabled()) return replyError(res, 'Razorpay credentials are not configured on the server', 503);
  const { p, existing } = await createOrGet(req, 'razorpay', 'api', 'INR');
  if (existing) {
    if (p.status === 'creating' || p.status === 'requires_review') return replyError(res, 'Order creation is processing or needs reconciliation; do not start a second charge', 409);
    if (p.status === 'failed' && !p.providerOrderId) return replyError(res, 'Previous provider request failed; use a new requestId after checking the Razorpay dashboard', 409);
    return success(res, { ...serialize(p), keyId: env.RAZORPAY_KEY_ID }, 'Existing donation order');
  }
  try {
    const order = await razorpayApi('/orders', 'POST', { amount: p.amountMinor, currency: 'INR', receipt: p.receipt, notes: { source: p.source, purpose: 'Prabhupadaanuga donation', internalId: String(p._id) } });
    if (!order?.id || order.amount !== p.amountMinor || order.currency !== p.currency) throw new ProviderError('Inconsistent Razorpay order response');
    p.providerOrderId = order.id;
    p.status = 'created';
    await p.save();
    return success(res, { ...serialize(p), keyId: env.RAZORPAY_KEY_ID }, 'Order created', 201);
  } catch (e) {
    // A network timeout can occur after the order was created remotely. Do not automatically retry.
    p.status = 'requires_review'; p.failureReason = 'Provider order creation outcome uncertain'; await p.save();
    throw e;
  }
}

async function setRazorpayPayment(p, gatewayPayment) {
  if (!p || gatewayPayment?.order_id !== p.providerOrderId || gatewayPayment?.amount !== p.amountMinor || gatewayPayment?.currency !== p.currency) {
    throw new ProviderError('Provider payment does not match the intended donation', 422);
  }
  if (p.providerPaymentId && p.providerPaymentId !== gatewayPayment.id && p.status === 'paid') {
    throw new ProviderError('Donation already linked to a different captured payment', 409);
  }
  if (gatewayPayment.status === 'captured') {
    if (p.status !== 'refunded') {
      await DonationPayment.updateOne({ _id: p._id, status: { $ne: 'refunded' } }, { $set: { status: 'paid', providerPaymentId: gatewayPayment.id, paidAt: p.paidAt || new Date(), failureReason: '' } });
    }
  } else if (gatewayPayment.status === 'authorized' && p.status !== 'paid' && p.status !== 'refunded') {
    await DonationPayment.updateOne({ _id: p._id, status: { $nin: ['paid', 'refunded'] } }, { $set: { status: 'awaiting_capture', providerPaymentId: gatewayPayment.id } });
  } else if (gatewayPayment.status === 'failed') {
    await DonationPayment.updateOne({ _id: p._id, status: { $nin: ['paid', 'refunded'] } }, { $set: { status: 'failed' } });
  }
}

export async function verifyRazorpay(req, res) {
  const { donationId, razorpay_order_id: orderId, razorpay_payment_id: paymentId, razorpay_signature: signature } = req.body;
  const p = await DonationPayment.findById(donationId);
  if (!p || !isOwner(p, req.user) || p.provider !== 'razorpay' || p.providerOrderId !== orderId) return replyError(res, 'Donation order not found', 404);
  if (!razorpayCheckoutValid(p.providerOrderId, paymentId, signature, env.RAZORPAY_KEY_SECRET)) return replyError(res, 'Invalid Razorpay checkout signature', 400);
  const remote = await razorpayApi(`/payments/${encodeURIComponent(paymentId)}`);
  await setRazorpayPayment(p, remote);
  const updated = await DonationPayment.findById(p.id);
  return success(res, serialize(updated), updated.status === 'paid' ? 'Payment captured and verified' : 'Payment verified; awaiting capture');
}

export async function paypalMe(req, res) {
  const { p, existing } = await createOrGet(req, 'paypal', 'paypal_me', 'USD');
  if (!existing) { p.status = 'external_unverified'; await p.save(); }
  return success(res, { ...serialize(p), paypalMeUrl, qrUrl: paypalQrUrl, note: 'This is a link to PayPal, not a verified donation transaction. Receipt and payment status cannot be inferred from a redirect.' }, 'Open PayPal.Me');
}

export async function createPaypal(req, res) {
  if (!paypalEnabled()) return replyError(res, 'PayPal REST API configuration is incomplete; PayPal.Me remains available', 503);
  const { p, existing } = await createOrGet(req, 'paypal', 'api', 'USD');
  if (existing) {
    if (['creating', 'requires_review'].includes(p.status)) return replyError(res, 'PayPal order creation is processing or needs reconciliation', 409);
    return success(res, { ...serialize(p), approvalUrl: p.approvalUrl || null }, 'Existing PayPal donation');
  }
  try {
    const order = await createPaypalOrder(p);
    const approvalUrl = order?.links?.find(x => ['payer-action', 'approve'].includes(x.rel))?.href;
    if (!order?.id || !approvalUrl || order.status === 'COMPLETED') throw new ProviderError('Unexpected PayPal order response');
    p.providerOrderId = order.id; p.approvalUrl = approvalUrl; p.status = 'pending_approval'; await p.save();
    return success(res, { ...serialize(p), approvalUrl }, 'PayPal order created', 201);
  } catch (e) {
    p.status = 'requires_review'; p.failureReason = 'PayPal order creation outcome uncertain'; await p.save(); throw e;
  }
}

function validatePaypalCapture(p, order) {
  if (!order || order.id !== p.providerOrderId) throw new ProviderError('PayPal order mismatch', 422);
  const purchases = order.purchase_units || [];
  const validPurchase = purchases.find(x => x.reference_id === p.receipt && x.amount?.currency_code === p.currency && x.amount?.value === fromMinor(p.amountMinor));
  if (!validPurchase) throw new ProviderError('PayPal amount/currency/receipt mismatch', 422);
  const captures = validPurchase.payments?.captures || [];
  const completed = captures.find(x => x.status === 'COMPLETED' && x.amount?.currency_code === p.currency && x.amount?.value === fromMinor(p.amountMinor));
  return completed || null;
}
export async function capturePaypal(req, res) {
  const p = await DonationPayment.findById(req.body.donationId);
  if (!p || !isOwner(p, req.user) || p.provider !== 'paypal' || p.mode !== 'api' || !p.providerOrderId) return replyError(res, 'PayPal order not found', 404);
  if (p.status === 'paid' || p.status === 'refunded') return success(res, serialize(p), 'Existing verified payment');
  // First fetch to avoid a second capture when the first request succeeded but the HTTP response was lost.
  let order = await paypalApi(`/v2/checkout/orders/${encodeURIComponent(p.providerOrderId)}`);
  if (order.status !== 'COMPLETED') {
    if (!['APPROVED', 'COMPLETING'].includes(order.status)) return replyError(res, 'PayPal payer approval is still pending', 409);
    if (order.status === 'APPROVED') order = await paypalApi(`/v2/checkout/orders/${encodeURIComponent(p.providerOrderId)}/capture`, 'POST', {}, `capture-${String(p.id)}`);
  }
  const capture = validatePaypalCapture(p, order);
  if (!capture) return success(res, serialize(p), 'PayPal capture is pending; check again later');
  await DonationPayment.updateOne({ _id: p._id, status: { $nin: ['paid', 'refunded'] } }, { $set: { status: 'paid', providerPaymentId: capture.id, paidAt: new Date(), failureReason: '' } });
  return success(res, serialize(await DonationPayment.findById(p.id)), 'PayPal capture verified');
}

export async function myPayments(req, res) {
  const limit = Math.max(1, Math.min(50, Math.floor(Number(req.query.limit) || 20)));
  const rows = await DonationPayment.find({ user: req.user._id }).sort({ createdAt: -1 }).limit(limit);
  return success(res, rows.map(serialize));
}
export async function paymentStatus(req, res) {
  if (!/^[a-f0-9]{24}$/i.test(req.params.id)) return replyError(res, 'Donation not found', 404);
  const p = await DonationPayment.findById(req.params.id);
  if (!p || !isOwner(p, req.user)) return replyError(res, 'Donation not found', 404);
  return success(res, serialize(p));
}

async function withWebhookDedup(provider, id, eventType, job) {
  if (!id || typeof id !== 'string' || id.length > 160) throw new ProviderError('Invalid webhook event ID', 400);
  const now = new Date();
  let event;
  try {
    event = await PaymentWebhookEvent.findOneAndUpdate({ provider, eventId: id, processedAt: null, $or: [{ processingAt: null }, { processingAt: { $lt: new Date(Date.now() - 120000) } }] },
      { $setOnInsert: { provider, eventId: id, eventType }, $set: { processingAt: now } }, { upsert: true, new: true });
  } catch (e) {
    if (e.code === 11000) return 'duplicate_or_in_progress';
    throw e;
  }
  if (!event) return 'duplicate_or_in_progress';
  try {
    await job();
    await PaymentWebhookEvent.updateOne({ _id: event._id }, { $set: { processedAt: new Date(), processingAt: null, error: '' } });
    return 'processed';
  } catch (e) {
    await PaymentWebhookEvent.updateOne({ _id: event._id }, { $set: { processingAt: null, error: 'Processing failed; check application logs' } });
    throw e;
  }
}

export async function razorpayWebhook(req, res) {
  if (!razorpayEnabled()) return replyError(res, 'Webhook is not configured', 503);
  const signature = req.headers['x-razorpay-signature'];
  if (!razorpayWebhookValid(req.body, signature, env.RAZORPAY_WEBHOOK_SECRET)) return replyError(res, 'Invalid webhook signature', 401);
  let event;
  try { event = JSON.parse(req.body.toString('utf8')); } catch { return replyError(res, 'Invalid JSON webhook payload', 400); }
  const eventId = req.headers['x-razorpay-event-id'];
  const result = await withWebhookDedup('razorpay', eventId, String(event.event || ''), async () => {
    const payment = event.payload?.payment?.entity;
    if (!payment?.order_id || !['payment.captured', 'payment.authorized', 'payment.failed', 'payment.refunded'].includes(event.event)) return;
    const p = await DonationPayment.findOne({ provider: 'razorpay', providerOrderId: payment.order_id });
    if (!p) return;
    if (payment.amount !== p.amountMinor || payment.currency !== p.currency) throw new ProviderError('Razorpay webhook amount/currency mismatch', 422);
    if (event.event === 'payment.refunded') {
      if (p.status === 'paid' && Number(payment.amount_refunded) >= p.amountMinor) {
        await DonationPayment.updateOne({ _id: p._id, status: 'paid' }, { $set: { status: 'refunded', refundedAt: new Date() } });
      }
      return;
    }
    const expected = { 'payment.captured': 'captured', 'payment.authorized': 'authorized', 'payment.failed': 'failed' }[event.event];
    // Event payload is a snapshot; do not reverse a previously captured donation.
    if (payment.status !== expected) return;
    await setRazorpayPayment(p, payment);
  });
  return success(res, { result }, 'Webhook accepted');
}

export async function paypalWebhook(req, res) {
  if (!paypalEnabled()) return replyError(res, 'PayPal webhook verification is not configured', 503);
  let event;
  try { event = JSON.parse(req.body.toString('utf8')); } catch { return replyError(res, 'Invalid webhook payload', 400); }
  if (!(await verifyPaypalWebhook(req.headers, event))) return replyError(res, 'Invalid PayPal webhook signature', 401);
  const result = await withWebhookDedup('paypal', event.id, event.event_type || '', async () => {
    if (event.event_type !== 'PAYMENT.CAPTURE.COMPLETED') return;
    const resource = event.resource || {};
    const orderId = resource.supplementary_data?.related_ids?.order_id;
    if (!orderId) return;
    const p = await DonationPayment.findOne({ provider: 'paypal', mode: 'api', providerOrderId: orderId });
    if (!p) return;
    {
      // Fetch the authoritative order and match its purchase-unit receipt, amount and capture.
      const order = await paypalApi(`/v2/checkout/orders/${encodeURIComponent(orderId)}`);
      const captured = validatePaypalCapture(p, order);
      if (!captured || captured.id !== resource.id) throw new ProviderError('PayPal capture could not be verified', 422);
      await DonationPayment.updateOne({ _id: p._id, status: { $nin: ['paid', 'refunded'] } }, { $set: { status: 'paid', providerPaymentId: captured.id, paidAt: new Date(), failureReason: '' } });
    }
  });
  return success(res, { result }, 'Webhook accepted');
}
