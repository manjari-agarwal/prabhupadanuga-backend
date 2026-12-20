import { Router } from 'express';
import { authenticate } from '../middlewares/authenticate.js';
import { uploadMedia } from '../controllers/media.controller.js';
import { hubMediaUpload } from '../middlewares/hubMediaUpload.js';

const router = Router();
router.use(authenticate);
router.post('/:type', ...hubMediaUpload, uploadMedia);

export default router;
