import { Request, Response } from 'express';
import { activeSports, cleanDisabledSports, marketNameFor, sportsShownTo, turnedOffSports } from '../services/sport.service';
import SupportService from '../services/support.service';
import { validTimezone } from '../utils/helpers';
import { currencyOfSettings, validCurrency, DEFAULT_CURRENCY } from '../utils/currency';
import { cloneBookmakers, createUserAgent, generateAccessToken, generateRefreshToken, ourBookmakers, sendTelegramAlert } from '../utils/helpers';
import logger from '../utils/logger';
import RecommendationService from '../services/recommendation.service';
import { AuthRequest } from '../types/express';
import mongoose from 'mongoose';
import RecommendationCommentService from '../services/recommendation-comment.service';
import UserBetService from '../services/user-bet.service';
import AuthService from '../services/authentication.service';
// import bcrypt from 'bcryptjs';
import UserService from '../services/user-detail.service';
import UtilityService from '../services/utility.service';
import SubscriptionService from '../services/subscription.service';
import UserSettingService from '../services/user-setting.service';
import ArbitrageService from '../services/arbitrage.service';
import ReferralService from '../services/referral.service';
import { SORT_OPTIONS } from './bet.controller';
import { myAccess } from './region.controller';
import { accessFor, activePlansOf } from '../services/access.service';
import { getCatalog, isOpenRegion, priceFor, scannerSpellings, DEFAULT_REGION } from '../services/catalog.service';
import PlanModel from '../infrastructure/mongodb/models/plan.model';
import SubscriptionModel from '../infrastructure/mongodb/models/subscription.model';
import { sanitizeAlertRules, MAX_ALERT_RULES } from '../utils/alert-rules';
import { sendTestPush } from './bot.controller';


export const getActivePlans = async (req: Request, res: Response) => {
  try {
    const subscriptionService = new SubscriptionService()
    const activePlans = await subscriptionService.getAllActivePlans()
    res.status(200).json({"status":true,data:activePlans});

  }
  catch (error: any) {
    logger.error(error.message);
    res.status(500).json({"status":false,  message: error.message });    
  }
}

export const getRecommendations = async (req: Request, res: Response) => {
  try {
    const recommendationService = new RecommendationService()
    const recommendations = await recommendationService.getAllRecommendations()
    res.status(200).json({"status":true,data:recommendations});

  }
  catch (error: any) {
    logger.error(error.message);
    res.status(500).json({"status":false,  message: error.message });    
  }
}

export const getRecommendation = async (req: Request, res: Response) => {
  try {
    const {recommendationId} = req.params;
    const recommendationService = new RecommendationService()
    const recommendations = await recommendationService.getRecommendation(recommendationId)

    const recommendationCommentService = new RecommendationCommentService()
    const comments = await recommendationCommentService.getRecommendationComments(recommendationId)

    res.status(200).json({"status":true,data:{...recommendations,comments}});
  }
  catch (error: any) {
    logger.error(error.message);
    res.status(500).json({"status":false,  message: error.message });    
  }
}

export const submitSupport = async (req: Request, res: Response) => {
  try {
    const {fullName,email,subject,message} = req.body;
    if(!fullName || !email || !subject || !message){
      return res.json({status:false, message: "All fields are required"});
    }
    const { userAgent, IpInfo } = await createUserAgent(req);
    const supportService = new SupportService()
    const createSupport = await supportService.createSupport({fullName,email,subject,message,IPAddress:userAgent.ip})

    const alert = `📩 New contact us enquiry submitted\n ${fullName} from ${userAgent?.location} submitted support message: '${subject}'`
    await sendTelegramAlert(alert)
    if(createSupport){
      res.status(200).json({"status":true,message:"We have received your message, our support team will process it and get back to you if needed"});      
    }
    else{
      res.status(200).json({"status":false, message:"Error: your message was not sent, try again or use other means of support to reach us out"});
    }

  }
  catch (error: any) {
    logger.error(error.message);
    res.status(500).json({"status":false,  message: error.message });    
  }
}



// ====== Authenticated routes ======
export const submitRecommend = async (req: AuthRequest, res: Response) => {
  try {
    const {topic,description} = req.body;
    if(!topic || !description){
      return res.json({status:false, message: "All fields are required"});
    }
  
    const authId = req.auth?._id
    const recommendationService = new RecommendationService()
    const createRecommendation = await recommendationService.createRecommendation({topic,description,authId})
    if(createRecommendation){
      const alert = `🤔Bookmaker suggestion📚\n ${req.auth?.username} submitted a bookmaker suggestion`
      await sendTelegramAlert(alert)
      res.status(200).json({"status":true,message:"Recommendation submitted successfully",data:createRecommendation});      
    }
    else{
      res.status(200).json({"status":false, message:"Error: your recommendation was not sent, try again or use other means of support to reach us out"});
    }

  }
  catch (error: any) {
    logger.error(error.message);
    res.status(500).json({"status":false,  message: error.message });  
  }
}

export const submitRecommendationVote = async (req: AuthRequest, res: Response) => {
  try {
    const {isUp,id} = req.body;
    if(!id){
      return res.json({status:false, message: "All fields are required"});
    }
  
    const authId = req.auth?._id
    const recommendationService = new RecommendationService()
    const createRecommendation = await recommendationService.updateRecommendation({_id:new mongoose.Types.ObjectId(id)},{$push:{votes:{authId,isUp,date:new Date()}}})
    if(createRecommendation){
      res.status(200).json({"status":true,message:"Recommendation submitted successfully",data:createRecommendation});      
    }
    else{
      res.status(200).json({"status":false, message:"Error: your recommendation was not sent, try again or use other means of support to reach us out"});
    }

  }
  catch (error: any) {
    logger.error(error.message);
    res.status(500).json({"status":false,  message: error.message });  
  }
}

export const submitRecommendationComment = async (req: AuthRequest, res: Response) => {
  try {
    const {replyId,message,recommendationId} = req.body;
    if(!message){
      return res.json({status:false, message: "Message field is required"});
    }
  
    const authId = req.auth?._id
    const recommendationCommentService = new RecommendationCommentService()
    let createRecommendationComment;
    if(replyId){
      // createRecommendationComment = await recommendationCommentService.updateRecommendationComment({_id:new mongoose.Types.ObjectId(recommendationId)},{$push:{replies:{authId,message,date:new Date()}}})
      createRecommendationComment = await recommendationCommentService.updateRecommendationComment({_id:new mongoose.Types.ObjectId(replyId)},{$push:{replies:{authId,message,date:new Date(),status:1}}})

    }
    else{
      createRecommendationComment = await recommendationCommentService.createRecommendationComment({message,authId,recommendationId,status:1})
    }
    if(createRecommendationComment){
      const alert = `🤔Bookmaker suggestion📚\n ${req.auth?.username} submitted a bookmaker suggestion comment`
      await sendTelegramAlert(alert)
      res.status(200).json({"status":true,message:"Comment submitted successfully", data:createRecommendationComment});      
    }
    else{
      res.status(200).json({"status":false, message:"Error: your comment was not sent, try again or use other means of support to reach us out"});
    }

  }
  catch (error: any) {
    logger.error(error.message);
    res.status(500).json({"status":false,  message: error.message });  
  }
}

export const saveBet = async (req: AuthRequest, res: Response) => {
  try {
    const {betId,betType,calculatorValues,historyLength} = req.body;
    if(!betId){
      return res.json({status:false, message: "Bet ID is required"});
    }
  
    const authId = req.auth?._id
    // The currency is the user's setting right now: saving stays one click, and the bet keeps it if they change it later
    const [settings] = await new UserSettingService().getUserSetting({authId})
    const currency = currencyOfSettings(settings)
    const userBetService = new UserBetService()
    const createUserBet = await userBetService.createUserBet({authId,betId:new mongoose.Types.ObjectId(betId),betType,historyLength,calculatorValues,currency})
    if(createUserBet){
      res.status(200).json({"status":true,message:"Bet saved successfully",data:createUserBet});      
    }
    else{
      res.status(200).json({"status":false, message:"Error: your bet was not saved, try again or use other means of support to reach us out"});
    }

  }
  catch (error: any) {
    logger.error(error.message);
    res.status(500).json({"status":false,  message: error.message });  
  }
}

// Totals count only bets in `currency` (the user's own); bets in other currencies are still listed and
// their profit is summed per currency in otherCurrencies, never added to the main total
function calculateDailyProfits(data, currency = DEFAULT_CURRENCY) {
  const monthData = {};
  const monthBets = {};
  let totalProfit = 0;
  const otherCurrencies: Record<string, number> = {};

  data.forEach(doc => {
    doc.currency = validCurrency(doc.currency) ?? DEFAULT_CURRENCY;
    const day = new Date(doc.createdAt).getUTCDate(); // get day of month (1-31)
    const wagers = doc.calculatorValues;

    // Total wagered
    const totalWager = wagers.reduce((sum, w) => sum + w.wager, 0);

    // Winning return (based on `won` index)
    const wonIndex = doc.won;
    if (wonIndex == null || wonIndex < 0 || wonIndex >= wagers.length) return; // skip invalid

    const winReturn = wagers[wonIndex].wager * wagers[wonIndex].odd;

    // Profit calculation
    const profit = parseFloat((winReturn - totalWager).toFixed(2));
    if (doc.currency !== currency) {
      otherCurrencies[doc.currency] = (otherCurrencies[doc.currency] ?? 0) + profit;
      monthBets[day] = [...(monthBets[day] ?? []), doc];
      return;
    }
    totalProfit += profit;

    // Add to daily totals
    if (!monthData[day]) {
      monthData[day] = { profit: 0, type: "profit" };
      monthBets[day] = [];
    }
    monthBets[day].push(doc);
    monthData[day].profit += profit;
  });

  // Fix type based on final profit value
  Object.keys(monthData).forEach(day => {
    monthData[day].type = monthData[day].profit >= 0 ? "profit" : "loss";
  });

  return {monthData,monthBets, totalProfit, currency, otherCurrencies};
}

export const getMonthlyProfit = async (req: AuthRequest, res: Response) => {
  try {
    const { year, month } = req.params;
    const authId = req.auth?._id
    const userBetService = new UserBetService()
    const monthlyProfit = await userBetService.getMonthlyProfit({ authId }, Number(year), Number(month))
    const [settings] = await new UserSettingService().getUserSetting({authId})
    const profitData = calculateDailyProfits(monthlyProfit, currencyOfSettings(settings));
    // console.log( profitData );

    res.status(200).json({"status":true,data:profitData});
  }
  catch (error: any) {
    logger.error(error.message);
    res.status(500).json({"status":false,  message: error.message });
  }
}


export const betHistories = async (req: AuthRequest, res: Response) => {
  try {
    const authId = req.auth?._id
    const userBetService = new UserBetService()
    // console.log({authId,status:1})
    const userBets = await userBetService.getBetHistories({authId,status:1},20)
    res.status(200).json({"status":true,data:userBets});

  }
  catch (error: any) {
    logger.error(error.message);
    res.status(500).json({"status":false,  message: error.message });    
  }
}

export const getBetHistory = async (req: AuthRequest, res: Response) => {
  try {
    const {historyId} = req.params;
    const authId = req.auth?._id
    const userBetService = new UserBetService()
    const userBets = await userBetService.getBetHistories({authId, _id:new mongoose.Types.ObjectId(historyId)},1)
    if(userBets.length > 0){
      let userBet = userBets[0]
      userBet = {...userBet,matchInfo:{...userBet.matchInfo,...userBet.matchInfo.history}}
      delete userBet.matchInfo.history
      // Only the name of this bet's market (the whole list of names is large). Works for a sport that is off too.
      const marketName = await marketNameFor(userBet.matchInfo.sport, userBet.matchInfo.marketCode)
      res.status(200).json({"status":true,data:userBet, marketName});
    }
    else{
      res.status(404).json({"status":false, message: "Bet history not found"});
    }
  }
  catch (error: any) {
    logger.error(error.message);
    res.status(500).json({"status":false,  message: error.message });    
  }
}

export const deleteBetHistory = async (req: AuthRequest, res: Response) => {
  try {
    const {historyId} = req.params;
    const authId = req.auth?._id
    const userBetService = new UserBetService()
    const userBets = await userBetService.updateUserBet({authId, _id:new mongoose.Types.ObjectId(historyId)},{status:-1})
    if(userBets){
      res.status(200).json({"status":true,message:"Bet deleted successfully"});
    }
    else{
      res.status(404).json({"status":false, message: "Bet history not found"});
    }
  }
  catch (error: any) {
    logger.error(error.message);
    res.status(500).json({"status":false,  message: error.message });    
  }
}


export const dashboardInit = async (req: AuthRequest, res: Response) => {
  try {
    const authId = req.auth?._id
    const userBetService = new UserBetService()
    const userBets = await userBetService.getBetHistories({authId,status:1},10)
    const userSettingService = new UserSettingService()
    const userSettings = await userSettingService.getUserSetting({authId})
    let settings = {}
    if(userSettings.length == 1){
      settings = userSettings[0]
    }
    const subscriptionService = new SubscriptionService()
    // const subscriptions = await subscriptionService.getSubscriptionHistories({authId, status:1})
    // let subscription = {}
    // if(subscriptions.length > 0){
    //   subscription = subscriptions[0]
    // }
    const activeSubscriptions = await subscriptionService.getActiveSubscription({authId, status:1})

    const userService = new UserService()
    const users = await userService.getUserDetail({authId:authId})
    let profile = {}
    if(users.length == 1){
      profile = users[0]
    }

    // ---- Overview for the dashboard cards. A failure here must not hide the old fields above.
    let overview: any = null
    try {
      const auth: any = req.auth
      const userSettings: any = settings
      const subscriptionSummary = await subscriptionService.getDashboardSummary(authId)
      const startsAt = subscriptionSummary.current?.startsAt ? new Date(subscriptionSummary.current.startsAt) : null
      const timezone = typeof userSettings?.timezone === 'string' ? userSettings.timezone : 'Africa/Lagos'
      const currency = currencyOfSettings(userSettings)
      const profit = await userBetService.getProfitOverview(authId, timezone, startsAt, 30, currency)

      const access = await accessFor(userSettings, await activePlansOf(authId))
      const myBookmakers: string[] = access.allowed
      const mySports: string[] = await sportsShownTo(userSettings) // on for everyone, not turned off by them
      const onSports = (await activeSports()).map(x => x.name)
      const live = await new ArbitrageService().getLiveSummary(mySports, scannerSpellings(myBookmakers)) // stored arbitrages may use the scanner's spelling

      const email = (auth?.verifications ?? []).find((v: any) => v.type === 'email')
      const devices: any[] = Array.isArray(auth?.devices) ? auth.devices : []
      const detail: any = profile
      const alertAt = Number(userSettings?.arbitrageAlert)
      let referral: any = null
      try { referral = await new ReferralService().overview(authId) }
      catch (error: any) { logger.error(`Dashboard referral failed: ${error.message}`) }
      overview = {
        currency, // amounts below are in this currency; bets in other currencies are in profit.otherCurrencies
        referral,
        subscription: subscriptionSummary,
        profit,
        live,
        filters: {
          alertAt: Number.isFinite(alertAt) && alertAt < 100 ? alertAt : null, // 100 is how "Off" is saved
          oddType: userSettings?.oddType ?? 'decimal',
          timezone,
          bookmakers: { selected: access.available.filter((b) => !access.disabled.includes(b.name)).length, total: access.available.length, off: access.available.map((b) => b.name).filter((n) => access.disabled.includes(n)), borrowed: access.borrowed.map((b) => b.name) },
          regions: access.regions,
          homeRegion: access.homeRegion,
          sports: { selected: mySports.length, total: onSports.length, off: onSports.filter(n => !mySports.includes(n)) },
        },
        setup: {
          emailVerified: email?.verifiedOn instanceof Date,
          email: auth?.email ?? null,
          telegramConnected: !!auth?.telegramChatId,
          pushEnabled: devices.some(d => d?.status !== 0 && d?.notificationSubscription),
          profileComplete: !!(detail?.firstName && detail?.lastName && (detail?.country || detail?.address?.country)),
        },
        account: {
          username: auth?.username,
          memberSince: auth?.createdAt ?? null,
          devices: devices
            .map(d => ({ browser: d?.browser, type: d?.type, location: d?.location, lastLogin: d?.lastLogin, active: d?.status !== 0 }))
            .sort((a, b) => new Date(b.lastLogin ?? 0).getTime() - new Date(a.lastLogin ?? 0).getTime())
            .slice(0, 5),
        },
      }
    }
    catch (error: any) {
      logger.error(`Dashboard overview failed: ${error.message}`)
    }
    res.status(200).json({"status":true,data:{recentBets:userBets,settings,activeSubscriptions:activeSubscriptions, profile, overview }});

  }
  catch (error: any) {
    logger.error(error.message);
    res.status(500).json({"status":false,  message: error.message });    
  }
}
export const betSettingsInit = async (req: AuthRequest, res: Response) => {
  try {
    const authId = req.auth?._id
    const userSettingService = new UserSettingService()
    const userSettings = await userSettingService.getUserSetting({authId})
    let settings = {}
    if(userSettings.length == 1){
      settings = userSettings[0]
    }
    const access = await myAccess(authId, settings)
    res.status(200).json({"status":true,data:{settings, bookmakers:ourBookmakers, sports: await activeSports(), disabledSports: turnedOffSports(settings), defClonedBookmakers: cloneBookmakers, access }});

  }
  catch (error: any) {
    logger.error(error.message);
    res.status(500).json({"status":false,  message: error.message });    
  }
}

export const getProfile = async (req: AuthRequest, res: Response) => {
  try {
    const auth = req.auth
    const userService = new UserService()
    // console.log({auth})
    // console.log({authId:auth?._id?.toString()})
    const authId = new mongoose.Types.ObjectId(auth._id as string);
    // let user = await userService.getUserDetailProfile({authId:auth?._id?.toString()})
    let user = await userService.getUserDetailProfile({authId})
    if(!user){
      return res.status(404).json({"status":false, message: "User not found"});
    }
    user = {...user,...user.auth,...user.address}
    if(user.devices.length > 0){
      for(let i=0; i<user.devices.length; i++){
        if(user.devices[i].status == 1){
          user.device = user.devices[i]
          break;
        }
      }
    }
    delete user.password
    delete user.auth
    delete user.JWT
    delete user.__v
    delete user.devices
    // delete user.createdAt
    delete user.updatedAt
    delete user.authId
    delete user._id
    res.status(200).json({"status":true,data:user});
  }
  catch (error: any) {
    logger.error(error.message);
    res.status(500).json({"status":false,  message: error.message });  
  }
}

export const updatePassword = async (req: AuthRequest, res: Response) => {
  try {
    const {oldPassword,newPassword, confirmPassword} = req.body;

    const auth = req.auth
    const authService = new AuthService()
    const updatePasswordAction = await authService.changePassword(oldPassword,newPassword,confirmPassword,auth)

    res.status(200).json(updatePasswordAction);
  }
  catch (error: any) {
    logger.error(error.message);
    res.status(500).json({"status":false,  message: error.message });  
  }
}


export const updateProfile = async (req: AuthRequest, res: Response) => {
  try {
    const user = req.body;
    const auth = req.auth
    // Check if required fields are filled
    if(user.firstName == "" || user.lastName == "" || user.email == "" || user.username == ""){
      return res.json({status:false, message: "Fill all required fields"});
    }
    // Check if email is valid
    if(!user.email.match(/^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/)){
      return res.json({status:false, message: "Invalid email address"});
    }
    // Check if email and username are unique
    const authService = new AuthService()
    const checkEmail = await authService.getAuthentication({email:user.email})
    if(checkEmail.length > 0 && !auth._id.equals(checkEmail[0]._id)){
      return res.json({status:false, message: "Email already exists"});
    }
    const checkUsername = await authService.getAuthentication({username:user.username})
    if(checkUsername.length > 0 && !auth._id.equals(checkUsername[0]._id)){
      return res.json({status:false, message: "Username already exists"});
    }

    // Update authentication
    const isEmailVerified = await authService.isEmailVerified(auth.email || "", auth.verifications)
    const needsVerification = isEmailVerified ? false : "email";
    const authId = new mongoose.Types.ObjectId(auth.id as string);
    const subscriptionService = new SubscriptionService()
    const activeSubscriptions = await subscriptionService.getActiveSubscription({authId, status:1})
    const status = {needsVerification, activeSubscriptions:activeSubscriptions} 

    const authUser = {id: auth._id as string, email: user.email as string, role: auth.role, username: user.username, sec: auth.password as string, status }
    const accessToken = generateAccessToken(authUser);
    const refreshToken = generateRefreshToken(authUser);

    const verificationsArchive =  req.auth.verificationsArchive
    let verifications =  req.auth.verifications

    //Update verification archive
    if(req.auth.email != user.email){
      // There is a change in email      
      if(verifications && verifications.length != 0){
        const emailVerification = verifications.find(v => 
          v.type === "email" && v.value === auth.email
        );
        verifications = verifications.filter(
          v => v.type !== "email" || v.value !== auth.email
        );
        verificationsArchive.push(emailVerification)
        verifications.push({type:"email", value:user.email,verifiedOn:false})       
      }
      else{
        logger.error(`Verifications does not exist for ${user.email}`)
      }
    }

    // Update authentication
    const updateAuth = await authService.updateAuthentication({_id:auth._id},{email:user.email,username:user.username,dialingCode:user.dialingCode,mobile:user.mobile,JWT:refreshToken, verifications, verificationsArchive})
    if(!updateAuth){
      return res.status(500).json({"status":false,  message: "Error: Failed to update user" });  
    }



    const address = {
      address:user.address,
      apartment:user.apartment,
      city:user.city,
      postalCode:user.postalCode,
      state:user.state,
      country:user.country
    }

    // Update user
    const userService = new UserService()
    const updateUser = await userService.updateUserDetail({authId:auth._id},{firstName:user.firstName,lastName:user.lastName,address})
    if(!updateUser){
      return res.status(500).json({"status":false,  message: "Error: Failed to update user" });  
    }


    res.status(200).json({"status":true,message:"Profile updated successfully",accessToken, refreshToken,user: authUser});
  }
  catch (error: any) {
    logger.error(error.message);
    res.status(500).json({"status":false,  message: error.message });  
  }
}

// updateBetSettings
export const updateBetSettings = async (req: AuthRequest, res: Response) => {
  try {
    const settings = {...req.body};
    delete settings.alertRules // saved only through /alert-rules, which checks them
    if ('sortBy' in settings && !SORT_OPTIONS.includes(settings.sortBy)) delete settings.sortBy // only a sort the page offers
    if ('timezone' in settings && !validTimezone(settings.timezone)) delete settings.timezone // only a real time zone name
    if ('currency' in settings) { const code = validCurrency(settings.currency); if (code) settings.currency = code; else delete settings.currency } // only a listed currency
    // changed only through their own endpoints
    delete settings.borrowedBookmakers; delete settings.borrowLocks; delete settings.regionPrompt; delete settings.telegramLink; delete settings.authId
    if ('region' in settings) {
      const code = await isOpenRegion(settings.region)
      if (code) { settings.region = code; settings.regionPrompt = 'changed' } else delete settings.region
    }
    if ('disabledBookmakers' in settings) {
      const known = (await getCatalog()).bookmakers.map((b) => b.name)
      settings.disabledBookmakers = Array.isArray(settings.disabledBookmakers)
        ? Array.from(new Set(settings.disabledBookmakers.filter((n: unknown) => typeof n === 'string' && known.includes(n as string))))
        : []
    }
    if ('disabledSports' in settings || 'sports' in settings) {
      // the sports they turned off (an older page sends the ones on instead); only sports from the list,
      // and the old "on" list kept in step (the production server still reads it)
      const off = 'disabledSports' in settings ? settings.disabledSports : turnedOffSports({ sports: Array.isArray(settings.sports) ? settings.sports : [] })
      Object.assign(settings, await cleanDisabledSports(off))
    }
    if ('alternatives' in settings) {
      // "group:REGION" -> a site of that group in that region
      const books = (await getCatalog()).bookmakers
      const clean: Record<string, string> = {}
      for (const [key, name] of Object.entries(settings.alternatives && typeof settings.alternatives === 'object' ? settings.alternatives : {})) {
        const [group, region] = String(key).split(':')
        if (books.some((b) => b.name === name && b.group === group && b.regions.includes(region))) clean[`${group}:${region}`] = String(name)
      }
      settings.alternatives = clean
    }
    if ('region' in settings || 'disabledBookmakers' in settings) {
      // keep the old "on" list in step too (older code and the production server still read it)
      const [current] = await new UserSettingService().getUserSetting({authId: req.auth?._id})
      const merged: any = { ...(current as any)?._doc ?? current ?? {}, ...settings }
      const access = await accessFor(merged, await activePlansOf(req.auth?._id))
      settings.bookmakers = access.available.filter((b) => !access.disabled.includes(b.name)).map((b) => b.name)
    }
    const authId = req.auth?._id
    const userSettingService = new UserSettingService()
    const updateSettings = await userSettingService.updateUserSetting({authId},{...settings})
    if(updateSettings){
      res.status(200).json({"status":true,message:"Settings updated successfully",data:updateSettings});
    }
    else{
      res.status(500).json({"status":false,  message: "Failed to update settings" });  
    }
  }
  catch (error: any) {
    logger.error(error.message);
    res.status(500).json({"status":false,  message: error.message });  
  }
}

export const pay4Subscription = async (req: AuthRequest, res: Response) => {
  try {
    const subscribe = req.body;
    const auth = req.auth
    // A plan is bought for one region; people can hold plans for several regions at the same time
    const regionCode = (await isOpenRegion(subscribe.region ?? subscribe.plan?.region)) ?? DEFAULT_REGION // the payment buttons send it inside the plan
    const region = (await getCatalog()).regions.find((r) => r.code === regionCode)
    const plan: any = subscribe?.plan?._id ? await PlanModel.findById(subscribe.plan._id).lean() : null
    if (!plan || !region) return res.status(400).json({"status":false, message: "Choose a plan and a region" });
    const price = priceFor(plan, region)
    if (!price) return res.status(400).json({"status":false, message: `The ${plan.name} plan is not sold in ${region.name}` });
    // a new plan for a region that already has one starts when that one ends
    const running: any = await SubscriptionModel.findOne({ authId: auth._id, status: 1, endDate: { $gte: new Date() }, $or: [{ region: regionCode }, ...(regionCode === DEFAULT_REGION ? [{ region: { $exists: false } }] : [])] }).sort({ endDate: -1 }).lean()
    const startDate = running ? new Date(running.endDate) : new Date();
    const endDate = new Date(startDate);
    endDate.setDate(startDate.getDate() + Number(plan.durationInDays));
    const { userAgent } = await createUserAgent(req);
    const newSubscription = {authId:auth._id, planId:new mongoose.Types.ObjectId(String(plan._id)), amount:price.amount, currency:price.currency, region:regionCode, startDate, endDate, transactionId:subscribe.transactionId, paymentMethod:subscribe.paymentMethod, paymentDate:new Date(), status:subscribe.isSuccessful?1:-2,IPAddress:userAgent.ip,transactionData:subscribe.transactionData }
    const subscriptionService = new SubscriptionService()
    const createSubscription = await subscriptionService.createSubscription(newSubscription)
    if(createSubscription){
      const alert = `💰New subscription 🤑\n User paid ${price.currency}${price.amount} for ${plan.name} in ${region.name} using ${subscribe.paymentMethod}`
      await sendTelegramAlert(alert)
      // The first paid plan of an invited user gives their inviter free days (never fails the payment)
      const reward = await new ReferralService().rewardInviter(auth._id, { _id: createSubscription._id, planId: newSubscription.planId, currency: newSubscription.currency, amount: Number(newSubscription.amount), status: newSubscription.status })
      if(reward){
        try { await sendTelegramAlert(`🎁 Referral reward\n ${reward.inviter} got ${reward.days} free days`) } catch {}
      }
      return res.status(200).json({"status":true,message:"Subscription registration successfully",data:createSubscription});
    }
    return res.status(500).json({"status":false,  message: "Failed to register subscription" });
  }
  catch (error: any) {
    logger.error(error.message);
    res.status(500).json({"status":false,  message: error.message });
  }
}

export const getSubscriptionHistory = async (req: AuthRequest, res: Response) => {
  try {
    const {historyId} = req.params;
    const authId = req.auth?._id
    const subscriptionService = new SubscriptionService()
    const subscriptions = await subscriptionService.getSubscriptionHistories({authId, _id:new mongoose.Types.ObjectId(historyId)})
    if(subscriptions.length > 0){
      res.status(200).json({"status":true,data:subscriptions[0]});
    }
    else{
      res.status(404).json({"status":false, message: "Subscription history not found"});
    }
  }
  catch (error: any) {
    logger.error(error.message);
    res.status(500).json({"status":false,  message: error.message });    
  }
}

export const subscriptionHistories = async (req: AuthRequest, res: Response) => {
  try {
    const authId = req.auth?._id
    const subscriptionService = new SubscriptionService()
    const subscriptions = await subscriptionService.getSubscriptionHistories({authId})
    res.status(200).json({"status":true,data:subscriptions});

  }
  catch (error: any) {
    logger.error(error.message);
    res.status(500).json({"status":false,  message: error.message });    
  }
}



export const getTutorialVideos = async (req: AuthRequest, res: Response) => {
  try {
    const utilityService = new UtilityService();
    const webSettings: any = await utilityService.getUtilityByName("web_settings");
    // Check if webSettings and youtubeVideos exist
    if(!webSettings || !Object.keys(webSettings.data).includes("youtubeVideos")){
      return res.status(404).json({"status":false, message: "No tutorial videos found"});
    }
    const { youtubeVideos } = webSettings.data;
    res.status(200).json({"status":true,data:youtubeVideos});
  }
  catch (error: any) {
    logger.error(error.message);
    res.status(500).json({"status":false,  message: error.message });    
  }
}

export const getLogRocketSettings = async (req: AuthRequest, res: Response) => {
  try {
    const utilityService = new UtilityService();
    const webSettings: any = await utilityService.getUtilityByName("web_settings");
    // Check if webSettings and isLogRocketActive exist
    if(!webSettings || !Object.keys(webSettings.data).includes("isLogRocketActive")){
      return res.status(404).json({"status":false, message: "LogRocket settings not found"});
    }
    const { isLogRocketActive } = webSettings.data;
    res.status(200).json({"status":true,data:isLogRocketActive});
  }
  catch (error: any) {
    logger.error(error.message);
    res.status(500).json({"status":false,  message: error.message });    
  }
}

// Push alert rules of the signed-in user
export const getAlertRules = async (req: AuthRequest, res: Response) => {
  try {
    const authId = req.auth?._id
    const [settings] = await new UserSettingService().getUserSetting({authId})
    res.status(200).json({status:true, data:{rules: settings?.alertRules ?? [], max: MAX_ALERT_RULES}});
  }
  catch (error: any) {
    logger.error(error.message);
    res.status(500).json({status:false, message: error.message });
  }
}

export const saveAlertRules = async (req: AuthRequest, res: Response) => {
  try {
    let rules
    try { rules = sanitizeAlertRules(req.body?.rules) }
    catch (e: any) { return res.status(400).json({status:false, message: e.message }) }
    const authId = req.auth?._id
    const saved = await new UserSettingService().updateUserSetting({authId},{alertRules: rules})
    if(!saved) return res.status(404).json({status:false, message: "Your settings were not found" });
    res.status(200).json({status:true, message:"Alert rules saved", data:{rules, max: MAX_ALERT_RULES}});
  }
  catch (error: any) {
    logger.error(error.message);
    res.status(500).json({status:false, message: error.message });
  }
}

export const testAlertPush = async (req: AuthRequest, res: Response) => {
  try {
    const result = await sendTestPush(req.auth?._id)
    res.status(result.status ? 200 : 400).json(result);
  }
  catch (error: any) {
    logger.error(error.message);
    res.status(500).json({status:false, message: error.message });
  }
}
