import mongoose from 'mongoose';
const schema = new mongoose.Schema({
  provider: { type: String, required: true },
  eventId: { type: String, required: true },
  eventType: { type: String, required: true },
  processedAt: { type: Date, default: null },
  processingAt: { type: Date, default: null },
  error: { type: String, default: '' }
}, { timestamps: true });
schema.index({ provider: 1, eventId: 1 }, { unique: true });
export default mongoose.model('PaymentWebhookEvent', schema);
