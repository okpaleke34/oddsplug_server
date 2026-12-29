import { Router } from 'express';
import * as admin from '../controllers/admin.controller';
import * as engine from '../controllers/engine.controller';
import { authenticateAdminToken } from '../middlewares/auth.middleware';
import * as catalog from '../controllers/catalog.controller';
import * as sport from '../controllers/sport.controller';
const router = Router();

// console.log("hello from admin routes")
// router.use(adminAuthCheck)
router.use(authenticateAdminToken)
router.get("/activity-page-init",admin.activityPageInit);
router.get("/matched-markets-list",admin.matchedMarketsList);
router.get("/matched-markets-page/:bookmaker/:sport",admin.matchedMarketsPage);
router.get("/our-markets/:sport",admin.ourMarkets);
router.get("/matched-markets-hints/:bookmaker/:sport",admin.matchedMarketsHints);
router.get("/bookmaker-translated-market/:bookmaker/:sport",admin.bookmakerTranslatedMarket);
router.get("/matched-market/:bookmaker/:sport",admin.bookmakerMatchedMarket);
router.post("/save-matched-markets-state",admin.saveMatchedMarketsState);
router.get("/verify-arbitrage/:arbId",admin.verifyArbitrage);
router.get("/verify-middle/:middleId",admin.verifyMiddle);
router.get("/hide-middle/:middleId",admin.hideMiddle);
router.get("/get-middle/:middleId",admin.getMiddle);
router.get("/exclusion-rule-list",admin.exclusionRulesList);
router.post("/add-exclusion-rule",admin.addExclusionRule);
router.post("/run-exclusion-rule",admin.runExclusionRule);
router.put("/edit-exclusion-rule",admin.editExclusionRule);
router.delete("/delete-exclusion-rule/:ruleId",admin.deleteExclusionRule);
router.post("/update-booking-code",admin.updateBookingCode);

router.get("/support-messages",admin.getSupportMessages);
router.get("/unread-support-messages",admin.getUnreadSupportMessagesCount);
router.post("/update-support-message",admin.updateSupportMessage);

router.get("/subscriptions",admin.getSubscriptions);

router.get("/broadcast/email-statistics",admin.getEmailStatistics);
router.get("/email-contacts",admin.getEmailContacts);
router.post("/broadcast/send-emails",admin.queueEmailBatch); 
router.get("/broadcast/email-unsubscribes",admin.getEmailUnsubscribes);
router.get("/broadcast/audience-options",admin.getEmailAudienceOptions);
router.post("/broadcast/audience-count",admin.countEmailAudience);
router.post("/broadcast/send-test",admin.sendTestEmail);

router.get("/users-page-info",admin.UsersPageInfo);
router.get("/administrators",admin.AdministratorsList);
router.get("/administrators/search-users",admin.AdministratorsSearchUsers);
router.get("/administrators/:username",admin.AdministratorDetail);
router.post("/administrators/set-role",admin.AdministratorSetRole);
router.get("/users-list",admin.UsersList);
router.get("/users-countries",admin.UsersCountries);
router.get("/users-sources",admin.UsersSources);
router.get("/dashboard",admin.AdminDashboard);
router.get("/catalog",catalog.getCatalogAdmin);
router.get("/sports",sport.listSportsAdmin);
router.post("/sports",sport.postSport);
router.post("/bookmakers",catalog.postBookmaker);
router.post("/bookmaker-icons",catalog.postBookmakerIcon); // the body is limited by express.json() (100 KB)
router.post("/regions",catalog.postRegion);
router.post("/region-prices",catalog.postRegionPrices);
router.get("/telegram/webhook",catalog.getTelegramWebhook);
router.post("/telegram/webhook",catalog.postTelegramWebhook);
router.get("/user-page-info/:username",admin.UserPageInfo);

router.get("/arbitrages-page-info",admin.arbitragesPageInfo);
router.get("/get-arbitrage/:arbId",admin.getArbitrage);





// routes based on engine > oddsplug_system db
router.post("/system/scan-histories",engine.systemScanHistories);
router.get("/system/scan-history/:scanId",engine.systemScanHistory);
router.post("/system/revalidate-histories",engine.systemRevalidateHistories);
router.get("/system/revalidate-history/:scanId",engine.systemRevalidateHistory);
router.get("/system/servers",engine.systemServers);
router.get("/system/server-options",engine.systemServerOptions);
router.post("/system/servers",engine.saveSystemServer);
router.put("/system/servers/:id",engine.saveSystemServer);

// Connect Teams: engine > oddsplug_s_<sport> db
router.get("/connect-teams/:sport/months",engine.connectTeamsMonths);
router.get("/connect-teams/:sport/days",engine.connectTeamsDays);
router.get("/connect-teams/:sport/day",engine.connectTeamsDay);
router.get("/connect-teams/:sport/matches",engine.connectTeamsMatches);
router.get("/connect-teams/:sport/search-teams",engine.connectTeamsSearch);
router.post("/connect-teams/:sport/connect",engine.connectTeamsLink);
router.delete("/connect-teams/:sport/teams/:teamId",engine.connectTeamsDeleteTeam);
router.post("/connect-teams/:sport/delete-events",engine.connectTeamsDeleteEvents);
router.get("/connect-teams/:sport/similar-names",engine.connectTeamsSimilarNames);
router.get("/connect-teams/:sport/similar-names/events",engine.connectTeamsSimilarNameEvents);
router.post("/connect-teams/:sport/connect-names",engine.connectTeamsLinkNames);

export default router;