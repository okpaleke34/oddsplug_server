import { Router } from 'express';
import { authenticateUserToken } from '../middlewares/auth.middleware';
import { requireVerifiedEmail } from '../middlewares/email-verified.middleware';
import * as user from '../controllers/user.controller';
import * as region from '../controllers/region.controller';
import * as sport from '../controllers/sport.controller';
import * as catalog from '../controllers/catalog.controller';
import useragent from "express-useragent";
import * as payment from '../controllers/payment.controller';

const router = Router();

router.get("/plans",user.getActivePlans);
router.get("/regions",region.listRegions); // public: regions, their bookmakers and prices
router.get("/sports",sport.listSports); // public: the sports that are on
router.get("/bookmaker-icons/:file",catalog.getBookmakerIcon); // public: uploaded bookmaker icons (<hash>.png)
router.get("/recommendations",user.getRecommendations);
router.get("/recommendation/:recommendationId",user.getRecommendation);
router.post("/support",useragent.express(),user.submitSupport);
router.get("/get-tutorial-videos",user.getTutorialVideos);
router.get("/get-logrocket-settings",user.getLogRocketSettings);

router.use(authenticateUserToken);
router.use(requireVerifiedEmail); // locked accounts must verify their email first (see the middleware for what stays open)

router.get("/dashboard",user.dashboardInit);
router.get("/bet-settings",user.betSettingsInit);
router.get("/access",region.getMyAccess);
router.post("/borrow",region.borrowBookmaker);
router.get("/region-status",region.regionStatus);
router.post("/region-choice",region.regionChoice);
router.post("/telegram/link",region.telegramLink);
router.post("/telegram/disconnect",region.telegramDisconnect);
router.get("/alert-rules",user.getAlertRules);
router.post("/alert-rules",user.saveAlertRules);
router.post("/alert-rules/test",user.testAlertPush);
router.get("/profile",user.getProfile); 

router.get("/bet-histories",user.betHistories);
router.get("/get-monthly-profit/:year/:month",user.getMonthlyProfit);
router.get("/bet-history/:historyId",user.getBetHistory);
router.get("/subscription-histories",user.subscriptionHistories);
router.get("/subscription-history/:historyId",user.getSubscriptionHistory);

router.post("/recommend",user.submitRecommend);
router.post("/recommendation-vote",user.submitRecommendationVote);
router.post("/recommendation-comment",user.submitRecommendationComment);
router.post("/save-bet",user.saveBet);
router.post("/update-password",user.updatePassword);
router.post("/update-profile",user.updateProfile);
router.post("/subscribe",useragent.express(),user.pay4Subscription);
router.post("/payments/start",useragent.express(),payment.start);
router.post("/payments/:reference/confirm",payment.confirm);
router.post("/bet-settings",user.updateBetSettings);

router.delete("/bet-history/:historyId",user.deleteBetHistory);

// router.get("/profile",courseList);
// router.route('/').get(getUsers).post(createUser);

export default router;