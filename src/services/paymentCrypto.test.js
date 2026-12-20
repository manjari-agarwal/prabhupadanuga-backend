import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { razorpayCheckoutValid, razorpayWebhookValid, toMinor, fromMinor } from './paymentCrypto.js';

test('INR amount decimal -> integer paise without float rounding', () => {
  assert.equal(toMinor('101.55', 'INR'), 10155);
  assert.equal(toMinor('1', 'INR'), 100);
  assert.equal(fromMinor(105), '1.05');
  for (const bad of ['1.005', '0.99', '-1', '1e3', 'NaN', '1000001.00']) assert.throws(() => toMinor(bad, 'INR'));
});
test('Razorpay checkout HMAC matches expected order & rejects tampered ids', () => {
  const secret = 'test-key-secret';
  const order = 'order_sample'; const payment = 'pay_sample';
  const signature = crypto.createHmac('sha256', secret).update(`${order}|${payment}`).digest('hex');
  assert.equal(razorpayCheckoutValid(order, payment, signature, secret), true);
  assert.equal(razorpayCheckoutValid(order, 'pay_changed', signature, secret), false);
  assert.equal(razorpayCheckoutValid(order, payment, 'bad-signature', secret), false);
});
test('Razorpay webhook uses raw bytes and rejects changed JSON formatting', () => {
  const secret = 'webhook-test-secret';
  const raw = Buffer.from('{"event":"payment.captured","payload":{"x":1}}');
  const signature = crypto.createHmac('sha256', secret).update(raw).digest('hex');
  assert.equal(razorpayWebhookValid(raw, signature, secret), true);
  assert.equal(razorpayWebhookValid(Buffer.from('{ "event":"payment.captured","payload":{"x":1}}'), signature, secret), false);
  assert.equal(razorpayWebhookValid(raw, '0'.repeat(64), secret), false);
});
