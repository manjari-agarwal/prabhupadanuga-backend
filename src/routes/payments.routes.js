import { Router } from 'express';
import { z } from 'zod';
import { authenticate } from '../middlewares/authenticate.js';
import { methods, createRazorpayOrder, verifyRazorpay, paypalMe, createPaypal, capturePaypal, myPayments, paymentStatus } from '../controllers/payments.controller.js';

const router = Router();
const validate = schema => (req, res, next) => { try { req.body = schema.parse(req.body); next(); } catch (error) { next(error); } };
const donationInput = z.object({
  requestId: z.string().uuid(),
  amount: z.string().regex(/^(?:0|[1-9]\d{0,7})(?:\.\d{1,2})?$/, 'Use a decimal amount string, e.g. 101.00'),
  source: z.enum(['home', 'menu', 'sankalp', 'other']).default('other')
}).strict();
router.get('/methods', methods);
router.use(authenticate);
router.post('/razorpay/order', validate(donationInput), createRazorpayOrder);
router.post('/razorpay/verify', validate(z.object({ donationId: z.string().regex(/^[a-f0-9]{24}$/i), razorpay_order_id: z.string().min(5).max(100), razorpay_payment_id: z.string().min(5).max(100), razorpay_signature: z.string().min(5).max(200) }).strict()), verifyRazorpay);
router.post('/paypal/me', validate(donationInput), paypalMe);
router.post('/paypal/order', validate(donationInput), createPaypal);
router.post('/paypal/capture', validate(z.object({ donationId: z.string().regex(/^[a-f0-9]{24}$/i) }).strict()), capturePaypal);
router.get('/history', myPayments);
router.get('/:id', paymentStatus);
export default router;
