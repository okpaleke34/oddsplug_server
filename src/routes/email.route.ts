import express, { Router } from 'express';
import * as email from '../controllers/email.controller';

// Public: opened from emails, so no login. Each request carries a signed link.
const router = Router();

router.post('/unsubscribe', email.unsubscribe);
router.post('/resubscribe', email.resubscribe);
router.post('/unsubscribe/one-click', email.unsubscribeOneClick);
// Amazon SNS posts its JSON as text/plain: read the body as text (signed by AWS, checked in the controller)
router.post('/ses-events', express.text({ type: '*/*', limit: '256kb' }), email.sesEvents);

export default router;
