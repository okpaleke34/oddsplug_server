import { Request, Response } from 'express';
import ArbitrageService from '../services/arbitrage.service';
import logger from '../utils/logger';
import {formatArbitragesForWebView, groupBySport, filterArbitragesByUserSettings, anonymizeData, ourBookmakers, validTimezone, DEFAULT_TIMEZONE } from "../utils/helpers";
import { activeSports, marketDefinitionsFor, tabSportNames, turnedOffSports } from '../services/sport.service';
import { verifyAccessToken } from '../middlewares/auth.middleware';
import mongoose from 'mongoose';
import { currencyOfSettings, DEFAULT_CURRENCY } from '../utils/currency';
import { accessFor, activePlansOf, applyAlternatives } from '../services/access.service';
import UserSettingService from '../services/user-setting.service';
import { anonymizeMiddles, applyMiddleAlternatives, findMiddles, formatMiddlesForWebView, sortMiddles } from '../services/middle.service';
import { IUserSetting } from '../infrastructure/mongodb/models/user-setting.model';


// export const authenticateUserToken = async (req, res, next) => {
//   const authHeader = req.headers.authorization;
//   const token = authHeader && authHeader.split(' ')[1];
//   if (token == null) return res.sendStatus(401);
  
//   jwt.verify(token, config.accessToken, async (err, user) => {
//     if (err){
//       // console.log({err})
//       if(err.name == "TokenExpiredError")
//           return res.status(403).json({status:false,message:"Token Expired, Log in again"});
//       else
//           return res.status(403).json({status:false,message:err.message});
//     }
//     const { email, id } = user.user
//       try {
//           const authService = new AuthService();
//           const auths = await authService.getAuthentication({ _id:id });
//           if(!auths || auths.length == 0){
//               res.status(400).json({status:false, message: "User does not exist" });
//           }
//           req.auth = auths[0];
//           next();
//       }  
//       catch (error:any) {
//           logger.error(`Error logging out: ${error}`)
//           res.json({status:false, message: error.message });
//       }
//   });
// };



// The sort orders the home page offers (saved per user in user_settings.sortBy)
export const SORT_OPTIONS = ['day-percentage', 'percentage-desc', 'percentage-asc', 'date-desc', 'date-asc', 'scan-desc', 'scan-asc'];

// The odds formats a user can choose in Bet Settings (the page converts the decimal odds it receives)
const ODD_TYPES = ['decimal', 'american', 'fractional', 'probability'];

type Viewer = { isLoggedIn: boolean; userSetting: IUserSetting | null; timezone: string; oddType: string; currency: string; allowed: string[]; aliases: Record<string, string> };

// Who is asking: a logged-in user (with their settings) or a visitor
const getViewer = async (req: Request): Promise<Viewer> => {
  const token = req.headers.authorization?.split(' ')[1];
  const user = await verifyAccessToken(token as string);
  const authId = user?.user?.id;
  // The browser sends its own time zone; it is used for visitors and for users who have not chosen one
  const browserTimezone = validTimezone(req.body?.timezone);
  if (!authId) return { isLoggedIn: false, userSetting: null, timezone: browserTimezone ?? DEFAULT_TIMEZONE, oddType: 'decimal', currency: DEFAULT_CURRENCY, allowed: [], aliases: {} };
  const [userSetting] = await new UserSettingService().getUserSetting({ authId: new mongoose.Types.ObjectId(authId as string) } as any);
  const saved: any = userSetting ?? {};
  // Bookmakers of their regions minus the ones they turned off, plus borrowed ones (monthly plan)
  const access = await accessFor(saved, await activePlansOf(authId));
  return {
    isLoggedIn: true,
    userSetting: userSetting ?? null,
    timezone: validTimezone(saved.timezone) ?? browserTimezone ?? DEFAULT_TIMEZONE,
    oddType: ODD_TYPES.includes(saved.oddType) ? saved.oddType : 'decimal',
    currency: currencyOfSettings(saved),
    allowed: access.allowed,
    aliases: access.aliases,
  };
};

// Arbitrages exactly as this viewer may see them: market names added, then hidden details for visitors,
// or the user's own sports, bookmakers and 1XBet clone for a logged-in user
const prepareForViewer = async (arbitrages: any[], viewer: Viewer) => {
  let ready: any[] = [];
  // A sport that is off for everyone is not shown, whatever the user chose
  const on = (await activeSports()).map((x) => x.name);
  const bySport: Record<string, any[]> = groupBySport(arbitrages.filter((a: any) => on.includes(a.sport)));
  for (const sportName of Object.keys(bySport)) {
    const definitions = await marketDefinitionsFor(sportName);
    if (definitions) ready = [...ready, ...formatArbitragesForWebView(bySport[sportName], definitions, viewer.timezone)];
    else logger.error(`Market definitions not found on ${sportName}`);
  }
  if (!viewer.isLoggedIn) return anonymizeData(ready);
  const s: any = viewer.userSetting;
  // Only arbitrages whose bookmakers are all in their regions (or borrowed), and their sports, each shown under
  // the site of a group (e.g. SportyBet / Football.com) they use
  return applyAlternatives(filterArbitragesByUserSettings(ready, {
    bookmakers: viewer.allowed,
    sports: on.filter((n) => !turnedOffSports(s).includes(n)), // not the ones they turned off
    clonedBookmakers: Array.isArray(s?.clonedBookmakers) ? s.clonedBookmakers : [],
  }), viewer.aliases);
};

export const fetchArbitrages = async (req: Request, res: Response) => {
  try {
    const viewer = await getViewer(req);
    const { sport, gameType } = req.body;
    const filter: any = { gameType, status: 1 };
    if (sport === "Others") {
      // sports without their own tab in the header (read the list fresh first)
      await activeSports();
      filter.sport = { $nin: tabSportNames() };
    }
    else if (sport != "All") filter.sport = sport;
    const activeArbitrages = await new ArbitrageService().getActiveArbitrages(filter);
    const data = await prepareForViewer(activeArbitrages, viewer);
    const saved = (viewer.userSetting as any)?.sortBy;
    res.status(200).json({ status: true, data, sortBy: SORT_OPTIONS.includes(saved) ? saved : null, timezone: viewer.timezone, oddType: viewer.oddType, currency: viewer.currency });
  }
  catch (error: any) {
    logger.error(error.message);
    res.status(500).json({ message: error.message });
  }
};

// Live updates: the page receives arbIds over the socket and asks for them here, so what it shows is
// prepared exactly like the list (the user's filters, clones, hidden details for visitors).
// Ids that are not returned are no longer active or not for this viewer, and the page removes them.
export const fetchArbitragesByIds = async (req: Request, res: Response) => {
  try {
    const ids = Array.isArray(req.body?.arbIds)
      ? Array.from(new Set(req.body.arbIds.filter((id: unknown) => typeof id === "string" && id.length > 0 && id.length < 200))).slice(0, 200)
      : [];
    if (ids.length === 0) return res.status(200).json({ status: true, data: [] });
    const viewer = await getViewer(req);
    const activeArbitrages = await new ArbitrageService().getActiveArbitrages({ arbId: { $in: ids }, status: 1 });
    const data = await prepareForViewer(activeArbitrages, viewer);
    res.status(200).json({ status: true, data, timezone: viewer.timezone, oddType: viewer.oddType });
  }
  catch (error: any) {
    logger.error(error.message);
    res.status(500).json({ message: error.message });
  }
};


// ---- Middles: the same viewer rules as arbitrages (sports that are on, the user's sports and bookmakers,
// the 1XBet clone and group alternatives, hidden details for visitors). Sorted by expected value, unknown last.
const prepareMiddlesForViewer = async (middles: any[], viewer: Viewer) => {
  let ready: any[] = [];
  const on = (await activeSports()).map((x) => x.name);
  const bySport: Record<string, any[]> = groupBySport(middles.filter((m: any) => on.includes(m.sport)));
  for (const sportName of Object.keys(bySport)) {
    const definitions = await marketDefinitionsFor(sportName);
    if (definitions) ready = [...ready, ...formatMiddlesForWebView(bySport[sportName], definitions, viewer.timezone)];
    else logger.error(`Market definitions not found on ${sportName}`);
  }
  if (!viewer.isLoggedIn) return sortMiddles(anonymizeMiddles(ready));
  const s: any = viewer.userSetting;
  return sortMiddles(applyMiddleAlternatives(filterArbitragesByUserSettings(ready, {
    bookmakers: viewer.allowed,
    sports: on.filter((n) => !turnedOffSports(s).includes(n)),
    clonedBookmakers: Array.isArray(s?.clonedBookmakers) ? s.clonedBookmakers : [],
  }), viewer.aliases));
};

const MIDDLE_TYPE_FILTER = ['positive', 'negative'];

// body: { sport, gameType, middleType?: "positive" | "negative", timezone }
export const fetchMiddles = async (req: Request, res: Response) => {
  try {
    const viewer = await getViewer(req);
    const { sport, gameType, middleType } = req.body ?? {};
    const filter: any = { gameType, status: 1 };
    if (MIDDLE_TYPE_FILTER.includes(middleType)) filter.middleType = middleType;
    if (sport === "Others") {
      await activeSports();
      filter.sport = { $nin: tabSportNames() };
    }
    else if (sport && sport != "All") filter.sport = sport;
    const data = await prepareMiddlesForViewer(await findMiddles(filter), viewer);
    res.status(200).json({ status: true, data, timezone: viewer.timezone, oddType: viewer.oddType, currency: viewer.currency });
  }
  catch (error: any) {
    logger.error(error.message);
    res.status(500).json({ message: error.message });
  }
};

// Live updates: the page gets middleIds over the socket ("middles:<sport>-<gametype>") and asks for them here.
// Ids that are not returned are no longer active or not for this viewer.
export const fetchMiddlesByIds = async (req: Request, res: Response) => {
  try {
    const ids = Array.isArray(req.body?.middleIds)
      ? Array.from(new Set(req.body.middleIds.filter((id: unknown) => typeof id === "string" && id.length > 0 && id.length < 200))).slice(0, 200)
      : [];
    if (ids.length === 0) return res.status(200).json({ status: true, data: [] });
    const viewer = await getViewer(req);
    const data = await prepareMiddlesForViewer(await findMiddles({ middleId: { $in: ids }, status: 1 }), viewer);
    res.status(200).json({ status: true, data, timezone: viewer.timezone, oddType: viewer.oddType });
  }
  catch (error: any) {
    logger.error(error.message);
    res.status(500).json({ message: error.message });
  }
};
