import mongoose from 'mongoose';

const donationPaymentSchema = new mongoose.Schema({
  user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  requestId: { type: String, required: true },
  provider: { type: String, enum: ['razorpay', 'paypal'], required: true },
  mode: { type: String, enum: ['api', 'paypal_me'], required: true },
  purpose: { type: String, enum: ['donation'], default: 'donation' },
  amountMinor: { type: Number, required: true, min: 1 },
  currency: { type: String, enum: ['INR', 'USD'], required: true },
  source: { type: String, enum: ['home', 'menu', 'sankalp', 'other'], default: 'other' },
  receipt: { type: String, required: true, unique: true },
  status: { type: String, enum: ['creating', 'created', 'pending_approval', 'awaiting_capture', 'paid', 'failed', 'requires_review', 'external_unverified', 'refunded'], default: 'creating', index: true },
  providerOrderId: { type: String, default: undefined },
  providerPaymentId: { type: String, default: undefined },
  failureReason: { type: String, default: '' },
  paidAt: { type: Date, default: null },
  refundedAt: { type: Date, default: null },
  approvalUrl: { type: String, default: '' }
}, { timestamps: true });
donationPaymentSchema.index({ user: 1, provider: 1, requestId: 1 }, { unique: true });
donationPaymentSchema.index({ provider: 1, providerOrderId: 1 }, { unique: true, partialFilterExpression: { providerOrderId: { $type: 'string' } } });
donationPaymentSchema.index({ provider: 1, providerPaymentId: 1 }, { unique: true, partialFilterExpression: { providerPaymentId: { $type: 'string' } } });
export default mongoose.model('DonationPayment', donationPaymentSchema);
