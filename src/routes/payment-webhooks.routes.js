import { Router } from 'express';
import { razorpayWebhook, paypalWebhook } from '../controllers/payments.controller.js';
const router = Router();
router.post('/webhook', razorpayWebhook); // Exact Razorpay dashboard URL: /api/payments/webhook
router.post('/paypal/webhook', paypalWebhook);
export default router;
