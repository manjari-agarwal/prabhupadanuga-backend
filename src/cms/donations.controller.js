import DonationPayment from '../models/DonationPayment.js';
const send = (res, data) => res.json({ success: true, statusCode: 200, message: 'Success', data });
const fail = (res, message) => res.status(422).json({ success: false, statusCode: 422, message, data: null });
const validDay = x => /^\d{4}-\d{2}-\d{2}$/.test(x) && new Date(`${x}T00:00:00Z`).toISOString().slice(0,10) === x;
export async function listDonations(req, res) {
  const page = Math.max(1, Math.min(100000, Math.floor(Number(req.query.page) || 1)));
  const limit = Math.max(1, Math.min(100, Math.floor(Number(req.query.limit) || 20)));
  const { provider, status, from, to } = req.query;
  if (provider && !['razorpay', 'paypal'].includes(provider)) return fail(res, 'Invalid provider');
  if (status && !['creating', 'created', 'pending_approval', 'awaiting_capture', 'paid', 'failed', 'requires_review', 'external_unverified', 'refunded'].includes(status)) return fail(res, 'Invalid status');
  if ((from && !validDay(from)) || (to && !validDay(to)) || (from && to && from > to)) return fail(res, 'Invalid date filters');
  const filter = { ...(provider ? { provider } : {}), ...(status ? { status } : {}) };
  if (from || to) filter.createdAt = { ...(from ? { $gte: new Date(`${from}T00:00:00Z`) } : {}), ...(to ? { $lt: new Date(Date.parse(`${to}T00:00:00Z`) + 86400000) } : {}) };
  const [items, total, breakdown] = await Promise.all([
    DonationPayment.find(filter).sort({ createdAt: -1, _id: -1 }).skip((page - 1) * limit).limit(limit).populate('user', 'name registrationId').lean(),
    DonationPayment.countDocuments(filter),
    DonationPayment.aggregate([{ $match: filter }, { $group: { _id: { provider: '$provider', currency: '$currency', status: '$status' }, count: { $sum: 1 }, paidMinor: { $sum: { $cond: [{ $eq: ['$status', 'paid'] }, '$amountMinor', 0] } } } }, { $sort: { '_id.provider': 1, '_id.currency': 1 } }])
  ]);
  return send(res, {
    items: items.map(p => ({ id: String(p._id), registrationId: p.user?.registrationId || '', donorName: p.user?.name || 'Unknown', requestId: p.requestId, provider: p.provider, mode: p.mode, receipt: p.receipt, amount: (p.amountMinor / 100).toFixed(2), currency: p.currency, status: p.status, providerOrderId: p.providerOrderId || null, providerPaymentId: p.providerPaymentId || null, paidAt: p.paidAt, createdAt: p.createdAt })),
    pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
    summary: breakdown.map(x => ({ provider: x._id.provider, currency: x._id.currency, status: x._id.status, count: x.count, verifiedPaidAmount: (x.paidMinor / 100).toFixed(2) }))
  });
}
