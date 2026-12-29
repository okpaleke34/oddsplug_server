import { Request, Response } from 'express';
import { adminDashboard, maskUser, userOverview } from '../services/admin-dashboard.service';
import { ourMarketsFor, toIdName } from '../services/sport.service';
import mongoose from 'mongoose';
import MatchedMarketService from '../services/matched-market.service';
import ArbitrageService from '../services/arbitrage.service';
import { fillMissingStats, filterArbList, sendTelegramAlert, translateBookmakerMarket } from '../utils/helpers';
import logger from '../utils/logger';
import ExclusionRuleService from '../services/exclusion-rule.service';
import AuthService from '../services/authentication.service';
import AdministratorService, { AdministratorError } from '../services/administrator.service';
import AdministratorActivity from '../infrastructure/mongodb/models/administrator-activity.model';
import ActivityService from '../services/activity.service';
import SupportService from '../services/support.service';
import SubscriptionService from '../services/subscription.service';
import { ADMIN_ROOM, getSocketIO } from '../utils/socket';
import { publishEmailJobs, splitPerRecipient } from '../consumers/progress.consumer';
import EmailUnsubscribeService, { normalizeEmail, unsubscribeLinks } from '../services/email-unsubscribe.service';
import { getCatalog } from '../services/catalog.service';
import EmailAudienceService, { cleanAudienceFilter } from '../services/email-audience.service';
import BroadcastService from '../services/broadcast.service';
import BroadcastRecipientService from '../services/broadcast-recipient.service';
import MiddleModel from '../infrastructure/mongodb/models/middle.model';
import { applyExclusionRulesToMiddles, expireAndAnnounceMiddles, findMiddlesWithHistory } from '../services/middle.service';


const domain = "https://oddsplug.com"

export const matchedMarketsList = async (req: Request, res: Response)=>{
  try{
    const matchedMarketService = new MatchedMarketService();
    const matchedMarkets = await matchedMarketService.getAllMatchedMarket();
    // Only the bookmaker and the sport, the sport written as an idName ("ice-hockey" -> "ice_hockey").
    // Records without a bookmaker or a sport are left out (not deleted).
    const seen = new Set<string>();
    const matchedMarketsItems: { bookmaker: string; sport: string }[] = [];
    for (const mm of matchedMarkets as any[]) {
      const sport = toIdName(mm.sport);
      if (!mm.bookmaker || !sport || seen.has(`${mm.bookmaker}|${sport}`)) continue;
      seen.add(`${mm.bookmaker}|${sport}`);
      matchedMarketsItems.push({ bookmaker: mm.bookmaker, sport });
    }
    res.json({ status: true, data: matchedMarketsItems });
  }
  catch(err){
    logger.error(`Error in matchedMarketsList: ${err}`)
    res.status(500).send({status:false,message:`Error Fetching matched market list: ${err}`})
  }

}

export const matchedMarketsPage = async (req: Request, res: Response)=>{
  try{      
    const {sport,bookmaker} = req.params
    const matchedMarketService = new MatchedMarketService();
    const mm: any = await matchedMarketService.findOneFor(bookmaker, sport);
    if(mm){
      const { matchedMarkets, translatedMarkets, ...details } = mm.toObject ? mm.toObject() : mm
      res.json({status:true,data:{...details, sport: toIdName(details.sport)}})
    }
    else{
      res.json({status:false,message:"No Matched Market Found"})
    }
  }
  catch(err){
    logger.error(`Error Fetching Page Information: ${err}`)
    res.status(500).send({status:false,message:`Error Fetching Page Information: ${err}`})
  }

}

// Our markets for the match page, from utilities (written by the engine's run_add_sport.py):
// { mock: { markets }, names: { data } }. Read fresh every time, so a new run of the engine shows at once.
export const ourMarkets = async (req: Request, res: Response)=>{
  try{
    const { idName, mock, names } = await ourMarketsFor(req.params.sport)
    if(!mock){
      return res.json({status:false,message:`utilities has no market_mock_${idName}. Run run_add_sport.py for this sport.`})
    }
    res.json({status:true,data:{idName, mock, names: names ?? {data:{}}}})
  }
  catch(err){
    logger.error(`Error in ourMarkets: ${err}`)
    res.status(500).send({status:false,message:`Error reading our markets: ${err}`})
  }
}


// What the OTHER bookmakers of this sport were matched to, to help suggest matches for this one:
// for each market name, which of our markets it was matched to and by how many bookmakers.
export const matchedMarketsHints = async (req: Request, res: Response)=>{
  try{
    const {sport,bookmaker} = req.params
    const matchedMarketService = new MatchedMarketService();
    const docs = await matchedMarketService.findForSport(sport);
    const groups = new Map<string, any>();
    for(const doc of docs as any[]){
      if(doc.bookmaker === bookmaker) continue
      const marketsById = new Map<string, any>((Array.isArray(doc.translatedMarkets) ? doc.translatedMarkets : []).map((m:any) => [m.id, m]))
      const counted = new Set<string>() // one vote per bookmaker market and market of ours
      for(const item of (Array.isArray(doc.matchedMarkets) ? doc.matchedMarkets : [])){
        for(const relation of (item?.relation ?? [])){
          const market = marketsById.get(relation.bookmaker_id)
          if(!market || !Array.isArray(relation.our_market_path)) continue
          const path: string[] = relation.our_market_path.slice(0, -1) // our market, without the outcome
          const voteKey = `${doc.bookmaker}|${market.id}|${path.join('>')}`
          if(counted.has(voteKey)) continue
          counted.add(voteKey)
          const condition: any[] = Array.isArray(market.condition) ? market.condition : []
          const description = condition.find((pair:any) => pair?.[0] === 'description')?.[1]
          const specifiers = condition.find((pair:any) => pair?.[0] === 'specifiers')?.[1]
          const groupKey = `${market.name}|${description ?? ''}|${specifiers ?? ''}|${path.join('>')}`
          const group = groups.get(groupKey) ?? {name: market.name, description, specifiers, path, count: 0}
          group.count += 1
          groups.set(groupKey, group)
        }
      }
    }
    res.json({status:true, data:[...groups.values()]})
  }
  catch(err){
    logger.error(`Error in matchedMarketsHints: ${err}`)
    res.status(500).send({status:false,message:`Error Fetching matched market hints: ${err}`})
  }
}

export const bookmakerTranslatedMarket = async (req: Request, res: Response)=>{
  try{
    const {sport,bookmaker} = req.params
    const matchedMarketService = new MatchedMarketService();
    const found = await matchedMarketService.findOneFor(bookmaker, sport);
    const matchedMarket = found ? [found] : [];
    if(matchedMarket.length == 1){
      if(matchedMarket[0].translatedMarkets.length === 0){
        // Translate the bookmaker market
        const mm = matchedMarket[0]
        const bookmakerMarket = await import(`../../assets/bookmakers/${mm.bookmakerMarket}`);
        const translatedBookmakerMarket = translateBookmakerMarket(mm.bookmaker,bookmakerMarket)
        let saved2DB = false
        if(translatedBookmakerMarket){
          // save to db
          const updated = await matchedMarketService.updateMatchedMarket({_id:mm._id},{translatedMarkets:translatedBookmakerMarket}) // the stored sport is left as it is
          saved2DB = updated?true:false
        }
        if(saved2DB){
          res.json({status:true,data:translatedBookmakerMarket})
        }
        else{
          res.json({status:false,message:"No Matched Market Found"})
        }
      }
      else{
        // Return the translated market
        res.json({status:true,data:matchedMarket[0].translatedMarkets})
      }
    }
    else{
      res.json({status:false,message:"No Matched Market Found"})
    }
  }
  catch(err){
    logger.error(`Error in bookmakerTranslatedMarket: ${err}`)
    res.status(500).send({status:false,message:`Error translating bookmaker market: ${err}`})
  }
}



export const bookmakerMatchedMarket = async (req: Request, res: Response)=>{
  try{
    const {sport,bookmaker} = req.params
    const matchedMarketService = new MatchedMarketService();
    const matchedMarket = await matchedMarketService.findOneFor(bookmaker, sport);
    if(matchedMarket){
      res.json({status:true,data:matchedMarket.matchedMarkets})
    }
    else{
      res.json({status:false,message:"No Matched Market Found"})
    }
  }
  catch(err){
    logger.error(`Error in bookmakerMatchedMarket: ${err}`)
    res.status(500).send({status:false,message:`Error Fetching Bookmaker Matched Market: ${err}`})
  }
}

export const saveMatchedMarketsState = async (req: Request, res: Response)=>{
  try{
    const {sport,bookmaker,matchedMarket,bookmakerMarket} = req.body ?? {}
    // Refuse an incomplete request: saving it would overwrite the stored data with nothing
    if(typeof sport !== "string" || typeof bookmaker !== "string" || !sport || !bookmaker){
      return res.status(400).json({status:false,message:"The bookmaker and the sport are required"})
    }
    if(!Array.isArray(matchedMarket) || !Array.isArray(bookmakerMarket)){
      return res.status(400).json({status:false,message:"The matched markets and the bookmaker markets must be sent as lists. Nothing was saved."})
    }
    const matchedMarketService = new MatchedMarketService();
    // found by sport written in any way ("ice_hockey" finds "ice-hockey"), saved by _id: the stored sport stays
    const existing: any = await matchedMarketService.findOneFor(bookmaker, sport);
    const updatedMatchedMarket = existing
      ? await matchedMarketService.updateMatchedMarket({_id:existing._id},{matchedMarkets:matchedMarket,translatedMarkets:bookmakerMarket})
      : null;
    if(updatedMatchedMarket){
      // Note who saved it (a failure here must not undo the save)
      try {
        const authId = (req as any).auth?._id
        if(authId){
          await AdministratorActivity.create({
            type: 'match_market',
            authId,
            data: { bookmaker, sport, matchedMarkets: matchedMarket.length, bookmakerMarkets: bookmakerMarket.length },
            status: 1,
          } as any)
        }
      } catch (activityError) {
        logger.error(`Could not record the match_market activity: ${activityError}`)
      }
      res.json({status:true,message:"Matched Markets State Saved"})
    }
    else{
      res.json({status:false,message:"No Matched Market Found"})
    }
  }
  catch(err){
    logger.error(`Error in saveMatchedMarketsState: ${err}`)
    res.status(500).send({status:false,message:`Error Saving matched market state: ${err}`})
  }
}


export const verifyArbitrage = async (req: Request, res: Response)=>{
  try{
    // console.log(req.auth._id)
    // TODO: Use req.auth._id to log which admin verified the arbitrage
    const {arbId} = req.params
    const arbitrageService = new ArbitrageService();
    const verifiedArbitrage = await arbitrageService.updateArbitrage({arbId},{verified:1}); 
    if(verifiedArbitrage){
      res.json({status:true,message:"arbitrage verified successfully"})
    }
    else{
      res.json({status:false,message:"Arbitrage verification failed"})
    }
  }
  catch(err){
    logger.error(`Error in verifyArbitrage: ${err}`)
    res.status(500).send({status:false,message:`Error verifying arbitrage: ${err}`})
  }
}


// ---- Middles: verify, hide (status 2: never shown or updated again) and look one up
export const verifyMiddle = async (req: Request, res: Response) => {
  try {
    const result = await MiddleModel.updateOne({ middleId: req.params.middleId }, { $set: { verified: 1 } })
    if (result.matchedCount) res.json({ status: true, message: "Middle verified successfully" })
    else res.json({ status: false, message: "Middle not found" })
  } catch (err) {
    logger.error(`Error in verifyMiddle: ${err}`)
    res.status(500).send({ status: false, message: `Error verifying middle: ${err}` })
  }
}

export const hideMiddle = async (req: Request, res: Response) => {
  try {
    const found = await MiddleModel.findOne({ middleId: req.params.middleId }).select('_id middleId sport gameType status').lean<any>()
    if (!found) return res.json({ status: false, message: "Middle not found" })
    await MiddleModel.updateOne({ _id: found._id }, { $set: { status: 2 } })
    // remove it from open pages (expireAndAnnounceMiddles only changes active ones: it is already 2 here)
    await expireAndAnnounceMiddles(getSocketIO(), [found])
    res.json({ status: true, message: "Middle hidden. Later scans will not show it again." })
  } catch (err) {
    logger.error(`Error in hideMiddle: ${err}`)
    res.status(500).send({ status: false, message: `Error hiding middle: ${err}` })
  }
}

export const getMiddle = async (req: Request, res: Response) => {
  try {
    const [middle] = await findMiddlesWithHistory({ middleId: req.params.middleId })
    res.json({ status: !!middle, data: middle ?? null })
  } catch (err) {
    logger.error(`Error in getMiddle: ${err}`)
    res.status(500).send({ status: false, message: `Error getting middle: ${err}` })
  }
}

const applyExclusionRule = async (rules: any[]) => {
  const arbitrageService = new ArbitrageService();
  const activeArbitrages = await arbitrageService.getActiveArbitrages({status:1});
  // console.log(rules)
  // console.log(activeArbitrages.length, "active arbitrages found");
  const { validArbitrages, rejectedArbitrages, rejectedArbitragesIds } = filterArbList(activeArbitrages, rules);
  // console.log(validArbitrages.length, "valid arbitrages found");
  // console.log(rejectedArbitrages.length, "rejected arbitrages found");
  const condition = { _id: { $in: rejectedArbitragesIds } }
  const newValueUpdate = { status: 2 }
  const updatedArbitragesCount = await arbitrageService.updateManyArbitrage(condition, newValueUpdate)
  // The same rules hide middles ("arbId" = middleId, "marketCode" = either bet's code)
  let updatedMiddlesCount = 0
  try { updatedMiddlesCount = await applyExclusionRulesToMiddles(rules) }
  catch (err) { logger.error(`applyExclusionRule: middles not checked: ${err}`) }
  if(updatedArbitragesCount || updatedArbitragesCount == 0){
    return {status:true,message:"Exclusion applied successful",updatedArbitragesCount,updatedMiddlesCount}
  }
  else{
    return {status:false,message:"Failed to apply exclusion rule"}
  }
}


// Example Controller usage
export const activityPageInit = async (req: Request, res: Response) => {
  const activityService = new ActivityService();
  try {
    // 1. Get the top cards
    const kpis = await activityService.getDashboardKPIs();

    // 2. Get the Daily Active Users list
    // const activeUsers = await activityService.getDailyActiveUsersDetails();

    // 3. Get Activity types breakdown
    const activityTypes = await activityService.getDailyActivityTypes();
    
    // 4. Get Graphs (Example: Current week and Current Year)
    const today = new Date();
    const startOfWeek = new Date(today); // Calculate your specific start of week logic
    startOfWeek.setDate(today.getDate() - today.getDay() + 1); // Monday
    const endOfWeek = new Date(today); // etc...
    
    const weeklyGraph = await activityService.getWeeklyUserGraph(startOfWeek, endOfWeek);
    const yearlyGraph = await activityService.getYearlyUserGraph(2026);

    res.json({status:true,data:{
      kpis,
      graphs: {
        weekly: weeklyGraph,
        yearly: yearlyGraph
      },
      todayActivityDistribution: activityTypes
    }});

  }
  catch(err){
    logger.error(`Error in addExclusionRule: ${err}`)
    res.status(500).send({status:false,message:`Error saving exclusion rule: ${err}`})
  }
};

export const exclusionRulesList = async (req: Request, res: Response)=>{
  try{
    const exclusionRuleService = new ExclusionRuleService();
    let exclusionRules = await exclusionRuleService.getAllExclusionRule();
    // Sort by status
    exclusionRules = exclusionRules.sort((a: any, b: any) => {
      if (a.status === b.status) {
        return 0;
      }
      return a.status === 1 ? -1 : 1;
    });
    res.json({status:true,data:exclusionRules})
  }
  catch(err){
    logger.error(`Error in exclusionRulesList: ${err}`)
    res.status(500).send({status:false,message:`Error Fetching Exclusion Rules: ${err}`})
  }
}

export const addExclusionRule = async (req: Request, res: Response)=>{
  try{
    const {name, rule, status} = req.body
    const adminId = "124323"
    // rule = {
    //   scanId: "any",
    //   marketCode: "p_highest_score_quarter",
    //   bookmaker: "any",
    //   sport: "Basketball",
    //   matchId: "Gmunden_Klosterneuburg_1743953400",
    //   gameType: "any",
    //   arbId: "any",
    // }

    // If status is not provided, set it to 0 which means the rule will apply once and not be running for the next arbitrages
    // if(!status){
    //   status = 0
    // }
    const rules = [rule]
    const applyResult = await applyExclusionRule(rules);
    if(applyResult.status){
      // Save the exclusion rule to the database
      const exclusionRuleService = new ExclusionRuleService();
      // const exclusionRule = await exclusionRuleService.createExclusionRule({name:"New Rule",adminId,rule:newRule,status:1});
      const exclusionRule = await exclusionRuleService.createExclusionRule({name,adminId,rule,status});
      if(exclusionRule){
        res.json({status:true,message:`Exclusion Rule Created, new rule was applied in ${applyResult.updatedArbitragesCount} arbitrages and ${applyResult.updatedMiddlesCount ?? 0} middles`})
      }
      else{
        res.json({status:false,message:`Exclusion Rule Not Created but new rule was applied in ${applyResult.updatedArbitragesCount} arbitrages`})
      }
    }
    else{
      res.json({status:false,message:`Exclusion rule was not created and new rule was not applied`})
    }
  }
  catch(err){
    logger.error(`Error in addExclusionRule: ${err}`)
    res.status(500).send({status:false,message:`Error saving exclusion rule: ${err}`})
  }
}



export const runExclusionRule = async (req: Request, res: Response)=>{
  try{
    const {rule} = req.body
    const rules = [rule]
    const applyResult = await applyExclusionRule(rules);
    if(applyResult.status){
      res.json({status:true,message:`Exclusion Rule was applied in ${applyResult.updatedArbitragesCount} arbitrages and ${applyResult.updatedMiddlesCount ?? 0} middles`})
    }
    else{
      res.json(applyResult)
    }
  }
  catch(err){
    logger.error(`Error in runExclusionRule: ${err}`)
    res.status(500).send({status:false,message:`Error in applying exclusion rule: ${err}`})
  }
}

export const editExclusionRule = async (req: Request, res: Response)=>{
  try{
    const {name, rule, status, id} = req.body
    const adminId = "124323"
    // // If status is not provided, set it to 0 which means the rule will apply once and not be running for the next arbitrages
    // if(!status){
    //   status = 0
    // }
    // Save the exclusion rule to the database
    const exclusionRuleService = new ExclusionRuleService();
    const updatedExclusionRule = await exclusionRuleService.updateExclusionRule({_id:id},{name,adminId,rule,status});
    if(updatedExclusionRule){
      res.json({status:true,message:"Exclusion rule updated successfully"})
    }
    else{
      res.json({status:false,message:"Failed to update Exclusion rule"})
    }
  }
  catch(err){
    logger.error(`Error in editExclusionRule: ${err}`)
    res.status(500).send({status:false,message:`Error updating exclusion rule: ${err}`})
  }
}

export const deleteExclusionRule = async(req: Request, res: Response)=>{
  try{
    const {ruleId} = req.params
    // Delete exclusion rule from the database
    const exclusionRuleService = new ExclusionRuleService();
    const deleteExclusionRuleResult = await exclusionRuleService.deleteExclusionRule(ruleId)
    if(deleteExclusionRuleResult){
      res.json({status:true,message:"Exclusion rule deleted successfully"})
    }
    else{
      res.json({status:false,message:"Failed to delete exclusion rule"})
    }
  }
  catch(err){
    logger.error(`Error in deleteExclusionRule: ${err}`)
    res.status(500).send({status:false,message:`Error deleting exclusion rule: ${err}`})
  }
}

export const updateBookingCode = async(req: Request, res: Response)=>{
  try{
    const {arbId, matchId,outcome,code} = req.body
    const updates = {[outcome]:code}
    const arbitrageService = new ArbitrageService();
    const result = await arbitrageService.updateBookingCode({arbId, matchId}, updates)
    res.json(result)
  }
  catch(err){
    logger.error(`Error in updateBookingCode: ${err}`)
    res.status(500).send({status:false,message:`Error updating booking code: ${err}`})
  }
}


export const getSupportMessages = async(req: Request, res: Response)=>{
  try{
    const supportService = new SupportService();
    const supportMessages = await supportService.getAllSupport()
    res.json({status:true, data:supportMessages})
  }
  catch(err){
    logger.error(`Error in fetching support messages: ${err}`)
    res.status(500).send({status:false,message:`Error in fetching support messages: ${err}`})
  }
}

export const getUnreadSupportMessagesCount = async(req: Request, res: Response)=>{
  try{
    const supportService = new SupportService();
    const totalUnreadSupportMessages = await supportService.countSupport({status:0})
    res.json({status:true, data:totalUnreadSupportMessages})
  }
  catch(err){
    logger.error(`Error in fetching support messages: ${err}`)
    res.status(500).send({status:false,message:`Error in fetching support messages: ${err}`})
  }
}

export const updateSupportMessage = async(req: Request, res: Response)=>{
  try{
    const {status, id} = req.body
    const supportService = new SupportService();
    const update = await supportService.updateSupport({_id:id},{status})
    if(update)
      res.json({status:true, data:"updated successfully"})
    else
      res.json({status:false, data:"Failed to update"})

  }
  catch(err){
    logger.error(`Error in updating support messages: ${err}`)
    res.status(500).send({status:false,message:`Error in updating support messages: ${err}`})
  }
}



export const getSubscriptions = async(req: Request, res: Response)=>{
  const now = new Date();
  const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);
  const endOfMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0, 23, 59, 59, 999);
  try{
    const subscriptionService = new SubscriptionService();
    const subscriptionsThisMonthAggregate = [
      {
        $match: {
          createdAt: { $gte: startOfMonth, $lte: endOfMonth },
          status: 1 // optional: only successful ones
        }
      },
      {
        $lookup: {
          from: 'authentications',           // collection name (lowercase, plural usually)
          localField: 'authId',
          foreignField: '_id',
          as: 'user'
        }
      },
      { $unwind: '$user' },
      {
        $project: {
          _id: 1,
          amount: 1,
          currency: 1,
          startDate: 1,
          endDate: 1,
          paymentDate: 1,
          transactionId: 1,
          paymentMethod: 1,
          createdAt: 1,
          username: '$user.username',
          email: '$user.email'
        }
      },
      { $sort: { createdAt: -1 } } // newest first
    ]
    const subscriptionsThisMonth = await subscriptionService.getAggregate(subscriptionsThisMonthAggregate)

    const activeSubscriptionsAggregate = [
      {
        $match: {
          endDate: { $gte: now },
          status: 1
        }
      },
      {
        $lookup: {
          from: 'authentications',
          localField: 'authId',
          foreignField: '_id',
          as: 'user'
        }
      },
      { $unwind: '$user' },
      {
        $project: {
          _id: 1,
          amount: 1,
          currency:1,
          startDate: 1,
          endDate: 1,
          username: '$user.username',
          email: '$user.email',
          daysLeft: {
            $round: [{ $divide: [{ $subtract: ['$endDate', now] }, 1000 * 60 * 60 * 24] }]
          }
        }
      },
      { $sort: { endDate: 1 } } // soonest to expire first
    ]
    const activeSubscriptions = await subscriptionService.getAggregate(activeSubscriptionsAggregate)

    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const weekStart = new Date(now);
    weekStart.setDate(now.getDate() - now.getDay()); // Sunday start; adjust if Monday
    weekStart.setHours(0,0,0,0);

    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
    const lastMonthStart = new Date(now.getFullYear(), now.getMonth() - 1, 1);
    const lastMonthEnd = new Date(now.getFullYear(), now.getMonth(), 0);
    const yearStart = new Date(now.getFullYear(), 0, 1);
    const revenueSummaryAggregate = [
      {
        $match: {
          status: 1,
          createdAt: { $gte: yearStart } // optimization: only this year+
        }
      },
      {
        $facet: {
          today: [
            { $match: { createdAt: { $gte: todayStart } } },
            { $group: { _id: null, total: { $sum: '$amount' } } }
          ],
          thisWeek: [
            { $match: { createdAt: { $gte: weekStart } } },
            { $group: { _id: null, total: { $sum: '$amount' } } }
          ],
          thisMonth: [
            { $match: { createdAt: { $gte: monthStart } } },
            { $group: { _id: null, total: { $sum: '$amount' } } }
          ],
          lastMonth: [
            { $match: { createdAt: { $gte: lastMonthStart, $lte: lastMonthEnd } } },
            { $group: { _id: null, total: { $sum: '$amount' } } }
          ],
          thisYear: [
            { $group: { _id: null, total: { $sum: '$amount' } } }
          ]
        }
      },
      {
        $project: {
          today: { $ifNull: [{ $arrayElemAt: ['$today.total', 0] }, 0] },
          thisWeek: { $ifNull: [{ $arrayElemAt: ['$thisWeek.total', 0] }, 0] },
          thisMonth: { $ifNull: [{ $arrayElemAt: ['$thisMonth.total', 0] }, 0] },
          lastMonth: { $ifNull: [{ $arrayElemAt: ['$lastMonth.total', 0] }, 0] },
          thisYear: { $ifNull: [{ $arrayElemAt: ['$thisYear.total', 0] }, 0] }
        }
      }
    ]
    const revenueSummary = await subscriptionService.getAggregate(revenueSummaryAggregate).then(results => results[0] || { today:0, thisWeek:0, thisMonth:0, lastMonth:0, thisYear:0 });

    const monthlyRevenueThisYearAggregate = [
      {
        $match: {
          status: 1,
          createdAt: { $gte: yearStart }
        }
      },
      {
        $group: {
          _id: { $month: '$createdAt' },
          totalAmount: { $sum: '$amount' }
        }
      },
      {
        $project: {
          month: '$_id',
          totalAmount: 1,
          _id: 0
        }
      },
      { $sort: { month: 1 } }
    ]
    const monthlyRevenueThisYear = await subscriptionService.getAggregate(monthlyRevenueThisYearAggregate)
    const weeklyRevenueLastAndThisMonth = await subscriptionService.getWeeklyRevenueLastAndThisMonth()
    

    res.json({status:true, data:{subscriptionsThisMonth, activeSubscriptions, revenueSummary,monthlyRevenueThisYear, weeklyRevenueLastAndThisMonth}})
  }
  catch(err){
    logger.error(`Error in fetching subscriptions: ${err}`)
    res.status(500).send({status:false,message:`Error in fetching subscriptions: ${err}`})
  }
}

    
export const getEmailContacts = async(req: Request, res: Response)=>{
  try{

    const authService = new AuthService();
    const getUserAggregate = [
  {
    $lookup: {
      from: "user_details",
      localField: "_id",
      foreignField: "authId",
      as: "details"
    }
  },

  {
    $unwind: {
      path: "$details",
      preserveNullAndEmptyArrays: true
    }
  },

  {
    $project: {
      email: 1,
      name: {
        $let: {
          vars: {
            trimmedName: {
              $trim: {
                input: {
                  $concat: [
                    { $ifNull: ["$details.firstName", ""] },
                    " ",
                    { $ifNull: ["$details.lastName", ""] }
                  ]
                }
              }
            }
          },
          in: {
            $cond: [
              { $eq: ["$$trimmedName", ""] },
              "$username",
              "$$trimmedName"
            ]
          }
        }
      }
    }
  }

  // Optional final cleanup
  // { $match: { email: { $exists: true } } },
  // { $sort: { name: 1 } }
];
    const getContacts = await authService.getAggregate(getUserAggregate)
    return res.json({status:true,data:getContacts})
  }
  catch(err){
    logger.error(`Error in fetching email contact: ${err}`)
    res.status(500).send({status:false,message:`Error in fetching email contact: ${err}`})
  }
}

export const getEmailStatistics = async(req: Request, res: Response)=>{
  try{
    const broadcastService = new BroadcastService()
    let broadcastStatistics = await broadcastService.getBroadcastStatistics();
    if(broadcastStatistics.length !== 0){
      broadcastStatistics = broadcastStatistics[0]
      broadcastStatistics = fillMissingStats(broadcastStatistics);
      return res.json({status:true,data:broadcastStatistics})      
    }
    res.json({status:false,message:"There are not email broadcast"})
  }
  catch(err){
    logger.error(`Error in fetching email statistics: ${err}`)
    res.status(500).send({status:false,message:`Error in fetching email statistics: ${err}`})
  }
}



// One page of the addresses that get no broadcast emails (unsubscribed, bounced or complained), plus the counts
export const getEmailUnsubscribes = async(req: Request, res: Response)=>{
  try{
    const { source, page, limit, search, sortKey, sortDir } = req.query
    const service = new EmailUnsubscribeService()
    const [list, counts] = await Promise.all([
      service.page({
        source: String(source ?? ''),
        page: Number(page),
        limit: Number(limit),
        search: String(search ?? ''),
        sortKey: String(sortKey ?? ''),
        sortDir: String(sortDir ?? ''),
      }),
      service.countsBySource(),
    ])
    res.json({status:true, data:{...list, counts}})
  }
  catch(err){
    logger.error(`Error in fetching the unsubscribed emails: ${err}`)
    res.status(500).send({status:false,message:`Error in fetching the unsubscribed emails: ${err}`})
  }
}

// The addresses Amazon SES sends from (see the mail worker's SES_FROM_* settings)
const TRANSACTIONAL_FROM = 'no-reply@mail.oddsplug.com'
const BROADCAST_FROM = 'updates@news.oddsplug.com'
const MAX_LISTED_RECIPIENTS = 5000 // addresses typed or pasted on the admin page in one send
const PUBLISH_CHUNK = 500          // jobs put on the queue per RabbitMQ round trip
const EMAIL_RE = /^[^\s@<>(),;:"]+@[^\s@<>(),;:"]+\.[^\s@<>(),;:"]{2,}$/

/** Typed or pasted recipients: valid addresses only, each address once (the first name given wins). */
function cleanListedRecipients(list: any): { recipients: any[]; invalid: number; duplicates: number } {
  const seen = new Set<string>()
  const recipients: any[] = []
  let invalid = 0
  let duplicates = 0
  for (const r of Array.isArray(list) ? list : []) {
    const email = String(r?.email ?? '').trim()
    if (!EMAIL_RE.test(email)) { invalid++; continue }
    const key = normalizeEmail(email)
    if (seen.has(key)) { duplicates++; continue }
    seen.add(key)
    const recipient: any = { email, name: String(r?.name ?? '').trim().slice(0, 100) }
    if (r?.authId && mongoose.isValidObjectId(r.authId)) recipient.authId = String(r.authId)
    recipients.push(recipient)
  }
  return { recipients, invalid, duplicates }
}

async function publishInChunks(queue: 'broadcast' | 'transactional', jobs: any[]) {
  for (let i = 0; i < jobs.length; i += PUBLISH_CHUNK) {
    await publishEmailJobs(queue, jobs.slice(i, i + PUBLISH_CHUNK))
  }
}

// What the targeting filters can choose from: countries and sign-up sources with their user counts, and the regions
export const getEmailAudienceOptions = async (req: Request, res: Response) => {
  try {
    const authService = new AuthService()
    const [countries, sources, catalog] = await Promise.all([
      authService.countryCounts('user'),
      authService.sourceCounts('user'),
      getCatalog(),
    ])
    res.json({
      status: true,
      data: {
        countries,
        sources: sources.sources,
        regions: (catalog.regions ?? []).map((r: any) => ({ code: r.code, name: r.name })),
      },
    })
  } catch (err) {
    logger.error(`Error in fetching the email audience options: ${err}`)
    res.status(500).send({ status: false, message: `Error in fetching the email audience options: ${err}` })
  }
}

// How many users a filter finds, and how many a broadcast would skip (unsubscribed, bounced, complained)
export const countEmailAudience = async (req: Request, res: Response) => {
  try {
    const data = await new EmailAudienceService().count(req.body?.filter)
    res.json({ status: true, data })
  } catch (err) {
    logger.error(`Error in counting the email audience: ${err}`)
    res.status(500).send({ status: false, message: `Error in counting the email audience: ${err}` })
  }
}

// The email as it will look, sent only to the signed-in admin
export const sendTestEmail = async (req: Request, res: Response) => {
  try {
    const { subject, body, type, title } = req.body
    const email = String(req.auth?.email ?? '')
    if (!subject || !body) return res.status(400).json({ status: false, message: 'Write the subject and the body first' })
    if (!EMAIL_RE.test(email)) return res.status(400).json({ status: false, message: 'Your account has no email address' })
    const isBroadcast = Number(type) === 2
    const recipient: any = { email, name: String(req.auth?.username ?? ''), authId: String(req.auth?._id ?? '') }
    // A broadcast test shows the real unsubscribe link (using it unsubscribes your own address)
    if (isBroadcast) Object.assign(recipient, unsubscribeLinks(email))
    const jobs = splitPerRecipient({
      batchId: 'test-email',
      from: isBroadcast ? BROADCAST_FROM : TRANSACTIONAL_FROM,
      subject: `[Test] ${subject}`,
      title: title || subject,
      body,
      provider: 2,
      type: isBroadcast ? 2 : 1,
      timestamp: new Date().toISOString(),
    }, [recipient])
    await publishEmailJobs(isBroadcast ? 'broadcast' : 'transactional', jobs)
    res.json({ status: true, message: `Test email queued for ${email}` })
  } catch (err) {
    logger.error(`Error in sending a test email: ${err}`)
    res.status(500).send({ status: false, message: `Error in sending the test email: ${err}` })
  }
}

/**
 * Send an email to listed recipients, or to a group of users found by targeting filters (`audience`).
 * A group send is always a broadcast: it skips unsubscribed addresses and carries the unsubscribe link.
 */
export const queueEmailBatch = async (req: Request, res: Response) => {
  try {
    const { subject, body, medium, title, audience } = req.body;
    const byFilter = audience !== undefined && audience !== null
    const type = byFilter ? 2 : Number(req.body.type)
    if(!subject || String(subject).trim() == ""){
      return res.status(400).json({status:false,message:'No subject provided' });
    }
    if(!body || String(body).trim() == ""){
      return res.status(400).json({status:false,message:'No body provided' });
    }
    if(![1, 2].includes(type)){
      return res.status(400).json({status:false,message:'No type provided' });
    }
    const isBroadcast = type === 2
    // The mail worker picks the sender: Amazon SES from these addresses, Namecheap only as a fallback for
    // transactional emails. Saved on the broadcast so the history shows where it came from.
    const from = isBroadcast ? BROADCAST_FROM : TRANSACTIONAL_FROM
    const provider = 2 // AWS SES

    // 1. Who gets it
    let sendTo: any[] = []
    let skipped = 0
    let invalid = 0
    let duplicates = 0
    let audienceRecord: any
    if (byFilter) {
      const filter = cleanAudienceFilter(audience?.filter ?? audience)
      const counts = await new EmailAudienceService().count(filter)
      sendTo = await new EmailAudienceService().recipients(filter)
      skipped = counts.unsubscribed
      audienceRecord = { mode: 'filter', filter, count: sendTo.length }
    } else {
      const listed = cleanListedRecipients(req.body.recipients)
      if (listed.recipients.length > MAX_LISTED_RECIPIENTS) {
        return res.status(400).json({ status: false, message: `At most ${MAX_LISTED_RECIPIENTS} listed recipients per send: use a group (targeting filters) for more` })
      }
      ;({ invalid, duplicates } = listed)
      sendTo = listed.recipients
      // Broadcasts (type 2) skip addresses that unsubscribed; transactional emails (type 1) go to everyone
      if (isBroadcast && sendTo.length) {
        const unsubscribed = await new EmailUnsubscribeService().unsubscribedAmong(sendTo.map((r: any) => r.email))
        const kept = sendTo.filter((r: any) => !unsubscribed.has(normalizeEmail(r.email)))
        skipped = sendTo.length - kept.length
        sendTo = kept
      }
      audienceRecord = { mode: 'list', count: sendTo.length }
    }
    if (!sendTo.length) {
      return res.status(400).json({
        status: false,
        message: skipped ? `All ${skipped} recipient(s) unsubscribed from broadcast emails: nothing to send` : 'No recipients to send to',
      });
    }
    logger.info(`Queueing email "${subject}" (type ${type}, ${audienceRecord.mode}) for ${sendTo.length} recipient(s), ${skipped} skipped`);

    // 2. Save the broadcast
    const batchId = crypto.randomUUID();
    const dispatcher = new mongoose.Types.ObjectId(req.auth?._id)
    const createBroadcast = await new BroadcastService().createBroadcast({ subject, body, medium: medium || 1, from, provider, type, dispatcher, audience: audienceRecord } as any)

    // Each broadcast recipient gets their own unsubscribe links (the email footer and the mail app's button)
    if (isBroadcast) {
      sendTo = sendTo.map((r: any) => ({ ...r, ...unsubscribeLinks(r.email, String(createBroadcast.id)) }))
    }

    // 3. One job per recipient, on the queue of its kind (account emails are always sent first)
    const jobs = splitPerRecipient({
      batchId,
      from,
      subject,
      title:title || "New Mail",
      body,
      provider,
      type,
      broadcastId:createBroadcast.id,
      timestamp: new Date().toISOString(),
    }, sendTo);
    await publishInChunks(isBroadcast ? 'broadcast' : 'transactional', jobs);

    // 4. Tell the page: queued, live updates follow (by batchId)
    const notes = [
      skipped ? `${skipped} unsubscribed skipped` : '',
      duplicates ? `${duplicates} duplicate(s) removed` : '',
      invalid ? `${invalid} invalid address(es) left out` : '',
    ].filter(Boolean)
    res.json({
      status: true,
      message: `Email queued for ${sendTo.length} recipient(s)${notes.length ? ` (${notes.join(', ')})` : ''}`,
      data: { batchId, total: sendTo.length, skipped, duplicates, invalid },
    });

  } catch (err) {
    logger.error(`Queue email error: ${err}`);
    res.status(500).json({ status: false, message: 'Failed to queue emails' });
  }
};

// ─── Progress messages from the Python mail worker (see consumers/progress.consumer.ts) ────

/** Save one delivery. Runs on only one API instance per message, so each email gets one row. */
export async function storeEmailProgress(msg: any) {
  const { email, authId, status, broadcastId, messageId, provider } = msg;
  const createValues: any = { broadcastId, contact: email, status } ;
  if(authId){
    createValues.authId = authId
  }
  if(messageId){
    createValues.messageId = String(messageId) // the provider's id (SES), used to match bounce and complaint reports
  }
  if(provider === 'ses' || provider === 'webmail'){
    createValues.provider = provider // which service actually sent it
  }
  await new BroadcastRecipientService().createBroadcastRecipient(createValues)
}

/** Show one delivery live on the admin page. Runs on every API instance. */
export function notifyEmailProgress(msg: any) {
  const { batchId, email, name, status, timestamp } = msg;
  // Only to signed-in admins: this holds the recipient's email and name
  getSocketIO().to(ADMIN_ROOM).emit("email_update", {
    batchId, 
    email,
    name,
    status,           // "sent", "failed", "delivered", etc.
    timestamp, 
  });
}

export const UsersPageInfo = async(req: Request, res: Response)=>{
  try{
    const authService = new AuthService();
    // Only the numbers: the accounts themselves are loaded a page at a time by `UsersList`
    const counts = await authService.roleCounts();

    const subscriptionService = new SubscriptionService();
    const activeSubscriptionCount = await subscriptionService.activeSubscriptionCount()


    // Current time reference
    const now = new Date();

    // Start of periods
    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const weekStart = new Date(now);
    weekStart.setDate(now.getDate() - now.getDay()); // Sunday as week start
    weekStart.setHours(0, 0, 0, 0);

    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
    const lastMonthStart = new Date(now.getFullYear(), now.getMonth() - 1, 1);
    const lastMonthEnd = new Date(now.getFullYear(), now.getMonth(), 0);
    const yearStart = new Date(now.getFullYear(), 0, 1);

    // ────────────────────────────────────────────────────────────────
    // 1. New users summary (today / week / month / last month / year)
    // ────────────────────────────────────────────────────────────────
    const newUsersSummaryAggregate = [
      {
        $match: {
          // Optional: only count real users (exclude bots, deleted, etc.)
          // role: { $nin: ["bot"] },
          createdAt: { $gte: yearStart } // optimization: limit to this year
        }
      },
      {
        $facet: {
          today: [
            { $match: { createdAt: { $gte: todayStart } } },
            { $count: "count" }
          ],
          thisWeek: [
            { $match: { createdAt: { $gte: weekStart } } },
            { $count: "count" }
          ],
          thisMonth: [
            { $match: { createdAt: { $gte: monthStart } } },
            { $count: "count" }
          ],
          lastMonth: [
            { $match: { createdAt: { $gte: lastMonthStart, $lte: lastMonthEnd } } },
            { $count: "count" }
          ],
          thisYear: [
            { $count: "count" }
          ]
        }
      },
      {
        $project: {
          today:      { $ifNull: [{ $arrayElemAt: ["$today.count", 0] }, 0] },
          thisWeek:   { $ifNull: [{ $arrayElemAt: ["$thisWeek.count", 0] }, 0] },
          thisMonth:  { $ifNull: [{ $arrayElemAt: ["$thisMonth.count", 0] }, 0] },
          lastMonth:  { $ifNull: [{ $arrayElemAt: ["$lastMonth.count", 0] }, 0] },
          thisYear:   { $ifNull: [{ $arrayElemAt: ["$thisYear.count", 0] }, 0] }
        }
      }
    ];

    const newUsersSummary = await authService.getAggregate(newUsersSummaryAggregate)
      .then(results => results[0] || {
        today: 0,
        thisWeek: 0,
        thisMonth: 0,
        lastMonth: 0,
        thisYear: 0
      });

    // ────────────────────────────────────────────────────────────────
    // 2. Monthly new users this year (for chart)
    // ────────────────────────────────────────────────────────────────
    const monthlyNewUsersThisYearAggregate = [
      {
        $match: {
          createdAt: { $gte: yearStart }
        }
      },
      {
        $group: {
          _id: { $month: "$createdAt" },
          count: { $sum: 1 }
        }
      },
      {
        $project: {
          month: "$_id",
          count: 1,
          _id: 0
        }
      },
      { $sort: { month: 1 } }
    ];

    const monthlyNewUsersThisYear = await authService.getAggregate(monthlyNewUsersThisYearAggregate);

    const weeklyNewUsersLastAndThisMonth = await authService.getWeeklyNewUsersLastAndThisMonth()
    res.json({status:true, data:{counts, activeSubscriptionCount, newUsersSummary,monthlyNewUsersThisYear, weeklyNewUsersLastAndThisMonth}})
  }
  catch(err){
    logger.error(`Error in fetching users page info: ${err}`)
    res.status(500).send({status:false,message:`Error in fetching users page info: ${err}`})
  }
}

// One page of accounts, searched and sorted in the database
export const UsersList = async(req: Request, res: Response)=>{
  try{
    const { role, page, limit, search, sortKey, sortDir } = req.query
    const authService = new AuthService();
    const data = await authService.usersPage({
      role: String(role ?? 'user'),
      page: Number(page),
      limit: Number(limit),
      search: String(search ?? ''),
      sortKey: String(sortKey ?? ''),
      sortDir: String(sortDir ?? ''),
    })
    res.json({status:true, data})
  }
  catch(err){
    logger.error(`Error in fetching users list: ${err}`)
    res.status(500).send({status:false,message:`Error in fetching users list: ${err}`})
  }
}

// How many users come from each country
export const UsersCountries = async(req: Request, res: Response)=>{
  try{
    const authService = new AuthService();
    const countries = await authService.countryCounts(String(req.query.role ?? 'user'))
    res.json({status:true, data:countries})
  }
  catch(err){
    logger.error(`Error in fetching users by country: ${err}`)
    res.status(500).send({status:false,message:`Error in fetching users by country: ${err}`})
  }
}

export const UsersSources = async(req: Request, res: Response)=>{
  try{
    const data = await new AuthService().sourceCounts(String(req.query.role ?? 'user'))
    res.json({status:true, data})
  }
  catch(err){
    logger.error(`Error in fetching users by source: ${err}`)
    res.status(500).send({status:false,message:`Error in fetching users by source: ${err}`})
  }
}

export const AdminDashboard = async(req: Request, res: Response)=>{
  // super admins and root only (the admin role has no dashboard)
  if(!['super_admin','root'].includes((req as any).auth?.role)) return res.status(403).json({status:false, message:'The dashboard is for super admins and root'})
  try{
    res.json({status:true, data: await adminDashboard()})
  }
  catch(err){
    logger.error(`Error in the admin dashboard: ${err}`)
    res.status(500).send({status:false,message:`Error in the admin dashboard: ${err}`})
  }
}

// ---- Administrators (root only) ----
// The route only checks that the caller is some kind of admin, so every handler checks for root itself.
const asRoot = async (req: Request, res: Response, work: (_caller: any, _service: AdministratorService) => Promise<unknown>) => {
  try {
    const caller: any = (req as any).auth;
    if (caller?.role !== 'root') {
      return res.status(403).json({ status: false, message: 'Only the root account can manage administrators.' });
    }
    const data = await work(caller, new AdministratorService());
    res.json({ status: true, data });
  } catch (err: any) {
    if (err instanceof AdministratorError) {
      return res.status(err.statusCode).json({ status: false, message: err.message });
    }
    logger.error(`Error in administrators: ${err}`);
    res.status(500).json({ status: false, message: `Error in administrators: ${err?.message ?? err}` });
  }
};

export const AdministratorsList = (req: Request, res: Response) =>
  asRoot(req, res, (caller, service) => service.list(caller));

export const AdministratorsSearchUsers = (req: Request, res: Response) =>
  asRoot(req, res, (_caller, service) => service.searchUsers(String(req.query.q ?? '')));

export const AdministratorDetail = (req: Request, res: Response) =>
  asRoot(req, res, (caller, service) => service.detail(caller, String(req.params.username)));

export const AdministratorSetRole = (req: Request, res: Response) =>
  asRoot(req, res, async (caller, service) => {
    const result = await service.setRole(caller, String(req.body?.username ?? ''), String(req.body?.role ?? ''));
    logger.info(`Role change by ${caller.username}: ${result.username} ${result.from} -> ${result.role}`);
    return result;
  });

// A number from a plain number, a numeric string or a decimal value ({$numberDecimal} / Decimal128)
const toNumber = (value: any): number => {
  if (typeof value === 'number') return value;
  return Number(String(value?.$numberDecimal ?? value));
};

// Guaranteed profit of an arbitrage from its calculator values: the smallest payout minus everything staked
const arbitrageProfit = (calculatorValues: any): number | null => {
  if (!Array.isArray(calculatorValues) || calculatorValues.length < 2) return null;
  const legs = calculatorValues.map((leg: any) => ({ odd: toNumber(leg?.odd), wager: toNumber(leg?.wager) }));
  if (legs.some((leg) => !Number.isFinite(leg.odd) || !Number.isFinite(leg.wager))) return null;
  const staked = legs.reduce((sum, leg) => sum + leg.wager, 0);
  const payout = Math.min(...legs.map((leg) => leg.odd * leg.wager));
  return payout - staked;
};

// The numbers on the user page, worked out from the user's saved bets and subscriptions
const userStats = (auth: any) => {
  const now = new Date();
  const bets: any[] = (Array.isArray(auth.bets) ? auth.bets : []).filter((bet: any) => bet.status !== -1);
  const arbitrageBets = bets.filter((bet) => bet.betType === 'arbitrage');
  const profits = arbitrageBets.map((bet) => arbitrageProfit(bet.calculatorValues)).filter((p): p is number => p !== null);

  const subscriptions: any[] = Array.isArray(auth.subscriptions) ? auth.subscriptions : [];
  const approved = subscriptions.filter((sub) => sub.status === 1);
  const activeNow = approved
    .filter((sub) => new Date(sub.startDate) <= now && new Date(sub.endDate) >= now)
    .sort((a, b) => new Date(b.endDate).getTime() - new Date(a.endDate).getTime())[0];

  return {
    totalBets: bets.length,
    arbitrageBets: arbitrageBets.length,
    arbitrageProfit: Math.round(profits.reduce((sum, p) => sum + p, 0) * 100) / 100,
    arbitrageProfitBets: profits.length, // bets the profit could be worked out for
    totalSubscriptions: approved.length,
    activeSubscription: activeNow
      ? {
          planName: activeNow.planName ?? null,
          endDate: activeNow.endDate,
          daysLeft: Math.max(0, Math.ceil((new Date(activeNow.endDate).getTime() - now.getTime()) / 86400000)),
        }
      : null,
  };
};

export const UserPageInfo = async(req: Request, res: Response)=>{
  try{
    const { username } = req.params
    const authService = new AuthService();
    // const getUserAggregate = [
    //   {
    //     $match: {
    //       username
    //     }
    //   },
    //   {
    //     $project: {
    //       password: 0,   // exclude password from the result
    //       JWT: 0         // exclude JWT field if it exists
    //     }
    //   }
    // ]

     const getUserAggregate = [
    // Step 1: Match the user by username in the auth collection
    {
      $match: {
        username: username
      }
    },

    // Step 2: Lookup the details from userDetails collection
    {
      $lookup: {
        from: "user_details",                   // name of the details collection (lowercase, pluralized by MongoDB usually)
        localField: "_id",                  // field in current (auth) collection
        foreignField: "authId",                   // field in userdetails collection
        as: "details"                          // output array field
      }
    },
    {
      $lookup: {
        from: "user_settings", 
        localField: "_id",
        foreignField: "authId",
        as: "settings"
      }
    },
    {
      $lookup: {
        from: "user_bets", 
        localField: "_id",
        foreignField: "authId",
        as: "bets"
      }
    },
    {
      // the user's subscriptions, each with the name of its plan
      $lookup: {
        from: "subscriptions",
        let: { authId: "$_id" },
        pipeline: [
          { $match: { $expr: { $eq: ["$authId", "$$authId"] } } },
          { $sort: { startDate: -1 } },
          { $lookup: { from: "plans", localField: "planId", foreignField: "_id", as: "plan" } },
          { $addFields: { planName: { $arrayElemAt: ["$plan.name", 0] } } },
          { $project: { plan: 0 } }
        ],
        as: "subscriptions"
      }
    },

    // Step 3: Unwind the details (since it's 1:1 relationship)
    { $unwind: { path: "$details", preserveNullAndEmptyArrays: true } },
    { $unwind: { path: "$settings", preserveNullAndEmptyArrays: true } },

    // Step 4: Project only the fields you want + merge details
    {
      $project: {
        password: 0,
        JWT: 0,
        __v: 0,
        authId: 0,            // remove from joined collection
        "details.__v": 0,
        "details._id": 0,    // optional: hide details._id if not needed
      }
    },

    // Step 5:  Final cleanup (optional)
    {
      $limit: 1
    }
  ]
    const getAuthentications = await authService.getAggregate(getUserAggregate)
    if(getAuthentications.length !== 1){
      res.json({status:false, message:`${username} matched ${getAuthentications.length} users`})
      return true
    }
    const auth: any = getAuthentications[0];
    // the summary is worked out from the full record; what is sent is masked (no push keys, codes, tokens, chat ids)
    const overview = await userOverview(auth).catch((e: any) => { logger.error(`User overview of ${username}: ${e?.message ?? e}`); return null })
    res.json({status:true, data:{...maskUser(auth), stats: userStats(auth), overview}})
  }
  catch(err){
    logger.error(`Error in fetching user page info: ${err}`)
    res.status(500).send({status:false,message:`Error in fetching user page info: ${err}`})
  }
}

export const arbitragesPageInfo = async(req: Request, res: Response)=>{
  try{
    const arbitrageService = new ArbitrageService()
    const aggregate = [
      {
        $match: { status: 1 }
      },
      {
        $group: {
          _id: { sport: "$sport", gameType: "$gameType" },
          count: { $sum: 1 }
        }
      },
      {
        $group: {
          _id: "$_id.sport",
          stats: {
            $push: {
              k: "$_id.gameType",
              v: "$count"
            }
          }
        }
      },
      {
        $project: {
          prematch: {
            $let: {
              vars: {
                p: {
                  $first: {
                    $filter: {
                      input: "$stats",
                      as: "s",
                      cond: { $eq: ["$$s.k", "prematch"] }
                    }
                  }
                }
              },
              in: { $ifNull: ["$$p.v", 0] }
            }
          },
          live: {
            $let: {
              vars: {
                l: {
                  $first: {
                    $filter: {
                      input: "$stats",
                      as: "s",
                      cond: { $eq: ["$$s.k", "live"] }
                    }
                  }
                }
              },
              in: { $ifNull: ["$$l.v", 0] }
            }
          },
          sport: "$_id",
          _id: 0
        }
      }
    ]
    const arbitrageStats = await arbitrageService.getAggregate(aggregate)
    arbitrageStats.sort((a, b) => a.sport.localeCompare(b.sport)); //Sort by sport name
    res.json({status:true, data:{arbitrageStats}})
  }
  catch(err){
    logger.error(`Error in arbitragesPageInfo: ${err}`)
    res.status(500).send({status:false,message:`Error fetching data: ${err}`})
  }
}


export const getArbitrage = async(req: Request, res: Response)=>{
  try{ 
    const {arbId} = req.params
    const arbitrageService = new ArbitrageService();
    const detailedArbitrages = await arbitrageService.getDetailedArbitrages({arbId})
    if(detailedArbitrages.length == 1){
      res.json({status:true,data:detailedArbitrages[0]})
    }
    else{
      res.json({status:false,message:"Failed to fetch arbitrage"})
    }
  }
  catch(err){
    logger.error(`Error in fetching arbitrage: ${err}`)
    res.status(500).send({status:false,message:`Error in fetching arbitrage: ${err}`})
  }
}
