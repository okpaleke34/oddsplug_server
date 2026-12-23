import { Router } from 'express';
import * as auth from '../controllers/auth.controller';
import { authenticateUserToken } from '../middlewares/auth.middleware';
import useragent from "express-useragent";

const router = Router();

(async () => {
  await auth.retrying().catch(console.error);
})();
// router.get("/profile",courseList); 
// router.route('/').get(getUsers).post(createUser);
router.post("/register",useragent.express(),auth.register);
router.post("/login",useragent.express(),auth.login);
router.post("/google",useragent.express(),auth.googleLogin);
router.post("/refresh-token",auth.refreshAccessToken);
router.post("/reset-password",auth.resetPassword);
router.post("/ssh-root",auth.SSHRoot);

router.post("/implement-email-verification",auth.implementEmailVerification);

router.use(authenticateUserToken);
router.post("/send-verification-message",auth.sendVerificationMessage);
router.get("/verification-status",auth.verificationStatus);
router.post("/notification-subscribe",useragent.express(),auth.subscribe2Notification);
router.post("/logout",useragent.express(),auth.logout);


export default router;