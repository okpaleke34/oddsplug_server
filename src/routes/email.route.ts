import { Router } from 'express';
import * as email from '../controllers/email.controller';

// Public: opened from emails, so no login. Each request carries a signed link.
const router = Router();

router.post('/unsubscribe', email.unsubscribe);
router.post('/resubscribe', email.resubscribe);
router.post('/unsubscribe/one-click', email.unsubscribeOneClick);

export default router;
