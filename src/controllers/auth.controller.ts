import jwt from "jsonwebtoken";
import { randomInt } from "crypto";
// import { auth } from '@/auth';
import { Request, Response } from 'express';
import { LEGACY_SPORT_NAMES } from '../services/sport.service';
import AuthService from '../services/authentication.service';
import fs from "fs"
import { OAuth2Client } from 'google-auth-library';
import AuthenticationModel from '../infrastructure/mongodb/models/authentication.model';
import { currencyForCountry } from '../utils/currency';
import { getCatalog, isOpenRegion, DEFAULT_REGION } from '../services/catalog.service';
import { sanitizeFirstTouch, classifySource } from '../utils/first-touch';
import ReferralService from '../services/referral.service';
import { createUserAgent, generateAccessToken, generateRefreshToken,genID,ourBookmakers, sendMail, sendTelegramAlert, generateUsernameVariations, getIpInfo, upsertVerification, createToken } from '../utils/helpers';
import bcrypt from 'bcryptjs';
import UserDetailService from "../services/user-detail.service";
import logger from '../utils/logger';
import { INotificationSubscription, IUserToken } from "../utils/types.d";
import { AuthRequest } from '../types/express.d';
import { IAuthentication } from '../infrastructure/mongodb/models/authentication.model';
import UserSettingService from '../services/user-setting.service';
import mongoose from 'mongoose';
import config from '../utils/config';
import { publishEmailJobs } from "../consumers/progress.consumer";
import BroadcastService from "../services/broadcast.service";
import { getSocketIO } from "../utils/socket";
import BroadcastRecipientService from "../services/broadcast-recipient.service";
import SubscriptionService from "../services/subscription.service";
import { verifyEmailBy } from "../services/email-verification.service";

// Used only if the welcome broadcast (config.welcomeBroadcastId) is missing, so new users still get a welcome
const DEFAULT_WELCOME_BODY = `<p>Your Oddsplug account is ready.</p>
<p>Oddsplug finds arbitrage and value bet opportunities across bookmakers in real time.</p>
<ul>
<li>Pick your bookmakers in <a href="https://oddsplug.com/account/bet-settings">Bet settings</a>.</li>
<li>Turn on alerts so you hear about new opportunities first.</li>
</ul>
<p>For updates and tips, join our <a href="https://t.me/OddsplugHQ">Telegram channel</a>.</p>
<p>Welcome aboard,<br>The Oddsplug team</p>`;

/**
 * Run one step of a registration after the account was created. A step that fails is logged
 * with what it was doing, and never stops the registration or removes the account.
 * `tries` > 1 repeats a step that failed (only for steps that are safe to repeat).
 * Returns what the step returned, or null when it failed.
 */
const attempt = async <T>(what: string, step: () => Promise<T>, tries = 1): Promise<T | null> => {
  for (let tryNumber = 1; tryNumber <= tries; tryNumber++) {
    try {
      const result = await step();
      return result ?? null;
    } catch (error: any) {
      logger.error(`Registration: failed to ${what} (try ${tryNumber} of ${tries}): ${error?.message ?? error}`);
    }
  }
  return null;
};

export const retrying = async () =>{

  // const io = getSocketIO();
  // const status = 1
  // const alertType = status?"success":"error"
  // io.emit("global_notification", {status, message:"Hello", timestamp:6321, alertType, email:"oddsplughq@gmail.com", authId:"688e6ae87a2c1456c832dc0d" });
  // return
  const authService = new AuthService();

  // const checkVerification = await authService.getAuthentication({_id:"688e6ae87a2c1456c832dc0d"})
  // console.log(checkVerification)


  // const checkVerification = await authService.isEmailVerified("oddsplughq@gmail.com")
  // console.log(checkVerification)
  return
  const allAuths = await authService.getAllAuthentication();


    const delayMs = 60_000;

    const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
    console.log(allAuths.length)
    // await delay(delayMs*20);

    let count = 0;

    for (const auth of allAuths) {
      count++;

      // console.log(auth.username, auth.devices?.length);
      // let myDevices = auth?.devices as any[]
      // let newDevices:any[] = []
      // for(const myDevice  of myDevices){
      //   if(myDevice.location == "Nigeria"){
      //     const ip_ = myDevice?.ip
      //     let ip = ip_.split(',')[0].trim();
      //     if (ip.startsWith('::ffff:') && ip.length > 7) {
      //       ip = ip.substring(7);
      //     }
      //     console.log(`-- ${ip_} -> ${ip}`)
      //     const IpInfo = await getIpInfo(ip)
      //     let location = "anonymous"
      //     if(IpInfo){
      //       location = `${IpInfo.city}, ${IpInfo.country}`
      //     }

      //     myDevice.location = location
      //     // console.error(myDevice)
      //     newDevices.push(myDevice)
          
      //     if (count % 40 === 0) {
      //       console.log("Batch of 45 finished → waiting 1 minute...");
      //       await delay(delayMs);
      //       console.log("1 minute passed → continuing...");
      //     }
      //   }
      //   else{
      //     console.log("Device not in nigeria", myDevice)
      //     newDevices.push(myDevice)
      //   }

      // }

      // save to DB
      // const updated = await authService.updateAuthentication({email:auth.email},{devices:newDevices})
      // const updated = await authService.updateAuthentication({email:auth.email},{verifications:[{type:"email", value:auth.email || "",verifiedOn:false}]})
      const updated = await authService.updateAuthentication({email:auth.email},{telegramChatId:"",verificationsArchive:[]})
      if(!updated){
        console.log(`===== ERROR in updating ${auth.username}`)
      }
      

      
    }

    console.log("All done!");
    console.log(allAuths.length)
}







type NewUserInput = {
  email: string;
  hashedPassword?: string | null;          // none for someone who only signs in with Google
  referralCode?: unknown;                  // the ?ref= invite code, if any
  firstTouch?: unknown;                    // where the browser first came from (utm tags, referring site)
  region?: unknown;                        // the region (country) they chose at sign up
  emailVerified?: boolean;                 // true when Google has already verified the address
  oauth?: { isOnlyLogin: boolean; details: { name: string; email: string; image: string; service: string; id: string } };
};

// Creates an account with everything a new user needs and returns the login tokens.
// From the moment the account exists it is never removed: every later step logs its own error and the sign up carries on.
const createNewUser = async (req: Request, { email, hashedPassword = null, referralCode, firstTouch, region, emailVerified = false, oauth }: NewUserInput) => {
    const authService = new AuthService();

    // Generate username from email address
    const usernameBase = email.split('@')[0];
    let i = 0;
    let username = ""
    const suggestedUsernames = generateUsernameVariations(usernameBase)
    while (username == "" || i < suggestedUsernames.length) {
      // check if username already exist
      username = suggestedUsernames[i]
      const checkUsername = await authService.getAuthentication({ username });
      if (checkUsername.length == 0 && username.length > 0) {
        // found it break the loop
        break
      }      
      i++;
    }
    
    const { userAgent, IpInfo } = await createUserAgent(req);
    const timezone = IpInfo?.timezone
    // Their region: what they chose at sign up, else their country if we serve it, else Nigeria
    const homeRegion = (await isOpenRegion(region)) ?? (await isOpenRegion(IpInfo?.countryCode)) ?? DEFAULT_REGION
    const homeCurrency = (await getCatalog()).regions.find((r) => r.code === homeRegion)?.currency ?? currencyForCountry(IpInfo?.countryCode)
    // const { country, city, zip: postalCode, regionName: state, timezone } = IpInfo ?? {};
    // const address = {
    //   address: "",
    //   apartment: "",
    //   city: city || "",
    //   postalCode: postalCode || "",
    //   state: state || "",
    //   country: country || "",
    // }

    
    // Create a new user using the email and hashed password
    // Their own referral code, and the code of whoever invited them (from the ?ref= sign up link). A failure here never blocks the sign up.
    let referral: any = null
    try { referral = await new ReferralService().forNewUser(referralCode) }
    catch (error: any) { logger.error(`Registration: could not prepare the referral of ${email}: ${error?.message ?? error}`) }
    // Where they came from, saved once with the account (the user cannot change it)
    try {
      const touch = sanitizeFirstTouch(firstTouch)
      referral = { myReferralCode: null, referralCode: null, affiliateUsed: null, ...(referral ?? {}) }
      referral.firstTouch = touch
      referral.referralSource = classifySource(touch, !!referral.referralCode)
    } catch (error: any) { logger.error(`Registration: could not save where ${email} came from: ${error?.message ?? error}`) }
    const auth = await authService.createAuthentication({ email: email.trim(), password:hashedPassword ?? undefined,role:"user", username: username.trim(),devices:[userAgent],telegramChatId:"",verificationsArchive:[],verifications:[{type:"email", value:email || "",verifiedOn:emailVerified ? new Date() : false}], referral, ...(oauth ? {isOAuth:oauth.isOnlyLogin, Oauth:oauth.details} : {}), ...(emailVerified ? {} : {verifyEmailBy:new Date(), welcomeEmailPending:true}) });
    const status = {needsVerification:emailVerified ? false : "email", activeSubscriptions:[], verifyBy: verifyEmailBy(auth, false)?.toISOString() ?? null}
    const user = {id: auth._id as string, email: auth.email as string, role: auth.role, username: auth.username, sec: auth.password as string, status }

    // ------------------------------------------------------------------------------------
    // From here on the account EXISTS and is never removed, whatever fails below. Every step
    // logs its own error (`attempt`) and the registration carries on with the next one.
    // ------------------------------------------------------------------------------------
    const authId = new mongoose.Types.ObjectId(auth._id as string);
    const who = `${auth.username} (${authId})`;

    // 1. The user details and settings come first, right after the account, so an account
    //    is not left without them by a later failure (e.g. the message queue being down)
    const userDetailService = new UserDetailService();
    const userAccount = await attempt(`create the user details of ${who}`, () => userDetailService.createUserDetail({authId}), 2); //, address
    if(!userAccount) logger.error(`Registration: ${who} has no user details, they must be created by hand`);

    const bookmakers = ourBookmakers.map(b => b.name)
    const sports = [...LEGACY_SPORT_NAMES] // the fixed list users' choices are read against (off sports included)
    const userSettingService = new UserSettingService()
    const userSettingAccount = await attempt(`create the user settings of ${who}`, () => userSettingService.createUserSetting({authId,arbitrageAlert:100,bookmakers,sports,disabledSports:[],timezone:timezone || "Africa/Lagos",currency:homeCurrency,region:homeRegion,regionPrompt:"chosen",disabledBookmakers:[],oddType:"decimal",clonedBookmakers:[{parent:"1XBet",bookmaker:"1XBet",customURL:"https://1xbet.ng/"}]}), 2);
    if(!userSettingAccount) logger.error(`Registration: ${who} has no user settings, they must be created by hand`);

    // Access token is sent as a header with any request that needs authentication, it is not visible in the request. irt expires every 15 minutes so it is set and refreshed every time
    const accessToken = generateAccessToken(user);
    // Refresh token is stored in JWT field in the authentications collection. It does not have expiration date
    const refreshToken = generateRefreshToken(user);
    // Update the JWT in the database
    const updateAuth = await attempt(`save the refresh token of ${who}`, () => authService.updateAuthentication({email}, {JWT:refreshToken}), 2);
    if(!updateAuth) logger.error(`Registration: the refresh token of ${who} was not saved, they will have to log in again`);

    // 2. Telegram alert, before the welcome email
    const alert = `🆕 User 🙇🏽‍♂️\n${username} ${oauth ? 'signed up with Google' : 'registered'} at ${userAgent?.location} with ${userAgent?.model} ${userAgent?.type} and ${userAgent?.browser}`
    await attempt(`send the Telegram alert for ${who}`, () => sendTelegramAlert(alert))

    // 3. A verified address (Google) gets the welcome email now. A password sign up gets the verification
    //    email; its welcome email follows once the address is verified (see `welcomeAfterVerification`).
    if(emailVerified){
      await attempt(`queue the welcome email of ${who}`, () => queueWelcomeEmail(auth))
    } else {
      await attempt(`queue the verification email of ${who}`, async () => {
        const result = await queueVerificationEmail(auth)
        if(!result.status) throw new Error(result.message)
      })
    }


    const newUser = {...user} as any
    newUser.authId = newUser.id
    delete newUser.id
    delete newUser.sec
    return { accessToken, refreshToken, user: newUser };
}

export const register = async (req: Request, res: Response) => {
  const { email, password } = req.body;
  try {
    const hashedPassword = await bcrypt.hash(password, 10);
    const authService = new AuthService();

    // Check if the user already exists
    const auths = await authService.getAuthentication({ email });
    if(auths.length > 0){
      res.status(400).json({status:false, message: "User already exists" });
      return;
    }

    const { accessToken, refreshToken, user } = await createNewUser(req, { email, hashedPassword, referralCode: req.body.referralCode, firstTouch: req.body.firstTouch, region: req.body.region });
    // Set the refresh token in the cookie
    res.cookie('refreshToken', refreshToken, { httpOnly: true, secure: config.env !== "development" });
    res.json({ status:true, accessToken, refreshToken, user });
  }
  catch (error:any) {
    res.status(400).json({status:false, message: error.message });
  }
};

export const login = async (req: Request, res: Response) => {
  const { email, password } = req.body;
  try {
    const authService = new AuthService();
    const auths = await authService.getAuthentication({ email });
    if(!auths || auths.length == 0){
      res.status(400).json({status:false, message: "User does not exist" });
      return;
    }
    if(auths.length > 1){
      res.status(400).json({status:false, message: "Multiple users with same email" });
      return;
    }
    const auth = auths[0];
    if(auth.isOAuth){
      // Because users authenticated via third party OAuth can't login with password
      res.status(400).json({status:false, message: "This account signs in with Google. Use Continue with Google, or reset your password to also sign in with one." });
      return;
    }
    try {
      if (await bcrypt.compare(password, auth.password as string)) {
        const isEmailVerified = await authService.isEmailVerified(auth.email || "", auth.verifications)
        const needsVerification = isEmailVerified ? false : "email";
        const authId = new mongoose.Types.ObjectId(auth.id as string);
        const subscriptionService = new SubscriptionService()
        const activeSubscriptions = await subscriptionService.getActiveSubscription({authId, status:1})
        const verifyBy = verifyEmailBy(auth, activeSubscriptions.length > 0)?.toISOString() ?? null // when the app locks until the email is verified
        const status = {needsVerification, activeSubscriptions:activeSubscriptions, verifyBy} 
        const user = {id: auth._id as string, email: auth.email as string, role: auth.role, username: auth.username, sec: auth.password as string, status }
        const accessToken = generateAccessToken(user);
        const refreshToken = generateRefreshToken(user); 
        // Check for devices
        const { userAgent, IpInfo } = await createUserAgent(req);
        if ('devices' in auth) {
          let updated = false
          const devices = auth.devices?.map(device=>{
            if(device.status == 1){
              device.status = 0
            }
            if(device.useragent == userAgent.useragent || device.ip == userAgent.ip){
              device.status = 1
              device.lastLogin = new Date()
              updated = true
            }
            return device
          })
          // update the devices or append new one
          if(updated)
            auth.devices = devices
          else
            auth.devices?.push(userAgent)
        }
        else{
          auth.devices = [userAgent]
        }
        const updateAuth = await authService.updateAuthentication({email}, {devices:auth.devices});
        const newUser = {...user} as any
        newUser.authId = newUser.id
        delete newUser.id
        delete newUser.sec
        res.cookie('refreshToken', refreshToken, { httpOnly: true, secure: config.env !== "development" });
        res.json({ status:true, accessToken, refreshToken, user:newUser });
      }
      else {
        res.json({status:false, message: 'Invalid credentials'});
      }
    } 
    catch(error:any) {
      logger.error(`Error logging in: ${error}`)   
      res.json({status:false, message: `Error logging in: ${error.message}`});
    }
  }
  catch (error:any) {
    logger.error(`Error logging in: ${error}`)
    res.json({status:false, message: error.message });
  }
};


const googleClient = new OAuth2Client();
const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// "Continue with Google": the browser sends the signed ID token Google gave it. We check the token with Google's keys
// (signature, our client id, expiry) and trust nothing else the browser says.
export const googleLogin = async (req: Request, res: Response) => {
  try {
    const { credential, referralCode } = req.body;
    if(!config.googleClientId){
      logger.error("Google sign in: GOOGLE_CLIENT_ID (or AUTH_GOOGLE_ID) is not set on the server")
      return res.status(503).json({status:false, message: "Google sign in is not available right now" });
    }
    if(typeof credential !== "string" || credential.length < 20){
      return res.status(400).json({status:false, message: "Missing Google credential" });
    }

    let payload;
    try {
      const ticket = await googleClient.verifyIdToken({ idToken: credential, audience: config.googleClientId });
      payload = ticket.getPayload();
    } catch (error: any) {
      logger.warn(`Google sign in: token rejected: ${error?.message ?? error}`)
      return res.status(401).json({status:false, message: "Google sign in failed. Please try again." });
    }
    const email = payload?.email?.trim();
    // An address Google has not verified could belong to someone else: never use it
    if(!payload || !email || payload.email_verified !== true){
      return res.status(403).json({status:false, message: "Your Google email address is not verified" });
    }
    const details = { name: payload.name ?? "", email, image: payload.picture ?? "", service: "google", id: payload.sub };

    const authService = new AuthService();
    const existing: any = await AuthenticationModel.findOne({ email: new RegExp(`^${escapeRegExp(email)}$`, "i") });

    // Staff accounts keep their own login. Google can open normal (and affiliate) accounts only.
    if(existing && !["user", "affiliate"].includes(existing.role)){
      return res.status(403).json({status:false, message: "This account cannot sign in with Google" });
    }

    let result: { accessToken: string; refreshToken: string; user: any };
    if(!existing){
      result = await createNewUser(req, { email, hashedPassword: null, referralCode, firstTouch: req.body.firstTouch, region: req.body.region, emailVerified: true, oauth: { isOnlyLogin: true, details } });
    }
    else {
      // A Google account already linked to this user must be the same Google account
      const linkedId = existing.Oauth?.id;
      if(linkedId && linkedId !== payload.sub){
        return res.status(403).json({status:false, message: "A different Google account is linked to this user" });
      }
      // Was the email ever verified? If not, whoever set the password may not own this address (they could have
      // signed up with someone else's email). Google proves the owner: remove that password and end every
      // session (access and refresh tokens) before linking. The owner can set a password with "reset password".
      // An account whose email was already verified keeps its password, as before.
      const wasVerified = await authService.isEmailVerified(existing.email || "", existing.verifications)
      const takeOver = !wasVerified
      const endedAt = new Date(Math.floor(Date.now() / 1000) * 1000) // whole second: tokens made below are not older
      // Link it (and mark the email verified: Google verified it).
      // Afterwards there is always an email entry for THIS address (exactly as saved) with a Date: otherwise the
      // email would still look unverified and every later Google login would take over again (and remove a
      // password set since). An entry for another address is left as it is, never marked verified.
      const linkedAt = new Date();
      const before: any[] = Array.isArray(existing.verifications) ? existing.verifications : [];
      const hasOwn = before.some((v: any) => v?.type === "email" && v.value === existing.email);
      const verifications = [
        ...before.map((v: any) =>
          v?.type === "email" && v.value === existing.email && !(v.verifiedOn instanceof Date) ? { ...v, verifiedOn: linkedAt } : v),
        ...(hasOwn ? [] : [{ type: "email", value: existing.email, verifiedOn: linkedAt }]),
      ];
      const authId = new mongoose.Types.ObjectId(existing.id as string);
      const subscriptionService = new SubscriptionService()
      const activeSubscriptions = await subscriptionService.getActiveSubscription({authId, status:1})
      const user = {id: existing._id as string, email: existing.email as string, role: existing.role, username: existing.username, sec: (takeOver ? undefined : existing.password) as string, status: {needsVerification:false, activeSubscriptions, verifyBy:null} }
      const accessToken = generateAccessToken(user);
      const refreshToken = generateRefreshToken(user);

      // Devices, the same way as the password login
      const { userAgent } = await createUserAgent(req);
      let devices: any[] = Array.isArray(existing.devices) ? existing.devices : []
      let updated = false
      devices = devices.map((device: any) => {
        if(device.status == 1) device.status = 0
        if(device.useragent == userAgent.useragent || device.ip == userAgent.ip){
          device.status = 1
          device.lastLogin = new Date()
          updated = true
        }
        return device
      })
      if(!updated) devices.push(userAgent)
      if(takeOver){
        await AuthenticationModel.updateOne({ _id: existing._id }, {
          $set: { Oauth: details, verifications, devices, isOAuth: true, sessionsEndedAt: endedAt, JWT: refreshToken },
          $unset: { password: "" },
        });
        logger.info(`Google sign in took over ${existing._id}: the email was never verified, so the password was removed and all sessions ended`)
      }
      else await AuthenticationModel.updateOne({ _id: existing._id }, { $set: { Oauth: details, verifications, devices } });
      // Google verified the address: a password sign up still waiting for its welcome email gets it now
      if(takeOver) await welcomeAfterVerification(existing._id)

      const newUser = {...user} as any
      newUser.authId = newUser.id
      delete newUser.id
      delete newUser.sec
      result = { accessToken, refreshToken, user: newUser };
    }

    res.cookie('refreshToken', result.refreshToken, { httpOnly: true, secure: config.env !== "development" });
    res.json({ status:true, accessToken: result.accessToken, refreshToken: result.refreshToken, user: result.user, isNewUser: !existing });
  }
  catch (error:any) {
    logger.error(`Google sign in failed: ${error?.message ?? error}`)
    res.status(400).json({status:false, message: "Google sign in failed. Please try again." });
  }
};


export const SSHRoot = async (req: Request, res: Response) => {
  const { email, password, authID } = req.body;
  try {
    const authService = new AuthService();
    const auths = await authService.getAuthentication({ email });
    if(!auths || auths.length == 0){
      res.status(400).json({status:false, message: "Root does not exist" });
      return;
    }
    if(auths.length > 1){
      res.status(400).json({status:false, message: "Multiple roots with same username" });
      return;
    }
    const auth = auths[0];
    if(auth.role !== "root"){
      res.status(400).json({status:false, message: "Nigga, who the fuck are you?" });
      return;
    }
    if(auth.isOAuth){
      // Because root authenticated via third party OAuth can't login with password
      res.status(400).json({status:false, message: "Root authenticated via third party OAuth" });
      return;
    }
    try {
      if (await bcrypt.compare(password, auth.password as string)) {
        const userAuth = await authService.getAuthenticationById(authID)
        if(!userAuth){
          res.status(400).json({status:false, message: "This user does not exist" });
          return
        }
        const isEmailVerified = await authService.isEmailVerified(auth.email || "", auth.verifications)
        const needsVerification = isEmailVerified ? false : "email";
        const authId = new mongoose.Types.ObjectId(auth.id as string);
        const subscriptionService = new SubscriptionService()
        const activeSubscriptions = await subscriptionService.getActiveSubscription({authId, status:1})
        const verifyBy = verifyEmailBy(auth, activeSubscriptions.length > 0)?.toISOString() ?? null // when the app locks until the email is verified
        const status = {needsVerification, activeSubscriptions:activeSubscriptions, verifyBy} 
        const user = {id: userAuth._id as string, email: userAuth.email as string, role: userAuth.role, username: userAuth.username, sec: userAuth.password as string, status  }
        const accessToken = generateAccessToken(user);
        const refreshToken = generateRefreshToken(user);
        const newUser = {...user} as any
        newUser.authId = newUser.id
        delete newUser.id
        delete newUser.sec
        res.cookie('refreshToken', refreshToken, { httpOnly: true, secure: config.env !== "development" });
        res.json({ status:true, accessToken, refreshToken, user:newUser });
      }
      else {
        res.json({status:false, message: 'Invalid credentials'});
      }
    } 
    catch(error:any) {
      logger.error(`Error logging in: ${error}`)   
      res.json({status:false, message: `Error logging in: ${error.message}`});
    }
  }
  catch (error:any) {
    logger.error(`Error logging in: ${error}`)
    res.json({status:false, message: error.message });
  }
};

const resetPasswordFunction = async (auth: IAuthentication, res: Response) => {
  // Someone who signed up with Google has no password yet. Their address was verified by Google, so we may email them one;
  // after that they can sign in either way (isOAuth is switched off below).
  try {
    const newPassword = genID(10)
    const hashedPassword = await bcrypt.hash(newPassword, 10);
    const authService = new AuthService();
    const updateAuth = await authService.updateAuthentication({_id:auth._id}, {password:hashedPassword, ...(auth.isOAuth ? {isOAuth:false} : {})});
    if(updateAuth){
      // const subject = "Oddsplug: Password Reset"
      // const message = `Your password has been reset to: ${newPassword}<br/>Thanks`
      // let contents = fs.readFileSync('./assets/mail.html').toString()
      // contents = contents.replace(/{{PAGE_TITLE}}/gi,"Password Reset")
      // contents = contents.replace(/{{MAIL_SUBJECT}}/gi,"Password Reset")
      // contents = contents.replace(/{{MAIL_GREETINGS}}/gi,`Hello ${auth.username},`)
      
      // const html = contents.replace(/{{MAIL_BODY}}/gi,message)
      // sendMail({subject,html,to:auth.email,callback:function(error, info){
      //   if (error) {
      //     logger.error(`Error resetting password: ${error}`);
      //     res.json({status:false,message:'Password reset successful but mail not sent'})
      //   }
      // }})

      // Send reset password email
      const broadcastService = new BroadcastService()
      const resetPasswordEmailBroadcast = await broadcastService.getBroadcastById("699dba9fe2d1ceaa6334463c")
      if(resetPasswordEmailBroadcast){
        const {from, subject, body:emailBody, provider} = resetPasswordEmailBroadcast
        const recipients = [{email:auth.email,name:auth.username,authId:auth.id}]
        const body = emailBody.replace(/\{\{NEW_PASSWORD\}\}/g, newPassword);
        
        const job = {
          batchId:"reset-password-email",
          from,
          subject,
          title:"Password Reset",
          body,
          provider,
          broadcastId:resetPasswordEmailBroadcast.id,
          recipients,
          total: recipients.length,
          timestamp: new Date().toISOString(),
        };
    
        // Publishing to the rabbitMQ Queue
        await publishEmailJobs('transactional', [job]);
      }
      res.json({status:true,message:'New password has been sent to your email address successfully'})
    }
    else{
      res.json({status:false, message: `Error resetting password`})
    }
  } 
  catch(error:any) {
    logger.error(`Error resetting password: ${error}`)
    res.json({status:false, message: `Error resetting password: ${error.message}`})
  }
}

export const resetPassword = async (req: Request, res: Response) => {
  const { user } = req.body;
  try {

    const authService = new AuthService();
    let auths = await authService.getAuthentication({ username:user });
    if(!auths || auths.length == 0){
      auths = await authService.getAuthentication({ email:user });
      if(!auths || auths.length == 0){
        res.status(400).json({status:false, message: "User does not exist" });
        return;
      }
      else{
        resetPasswordFunction(auths[0],res)
      }
    }
    else{
      resetPasswordFunction(auths[0],res)
    }
    
  }
  catch (error:any) {
    logger.error(`Error logging in: ${error}`)
    res.json({status:false, message: error.message });
  }
};
  
// A token issued before the account's sessions were ended (iat is in whole seconds)
export const tokenEnded = (iat: unknown, sessionsEndedAt: unknown) =>
  sessionsEndedAt instanceof Date && (typeof iat !== "number" || iat < Math.floor(sessionsEndedAt.getTime() / 1000));

// Token refresh route
export const refreshAccessToken = async (req: Request, res: Response) => {
  const refreshToken = req.cookies.refreshToken;
  // console.log("Access token refreshed",{refreshToken},req.cookies)
  if (!refreshToken) return res.status(200).json({status:false, message: "No refresh token" });
  // console.log({refreshToken})
  // console.log(config.refreshToken)
  jwt.verify(refreshToken, config.refreshToken, async (err, user:any) => {
    if (err || !user) return res.status(200).json({status:false, message: "Invalid refresh token" });
    // TODO: Randomly check if the JWTtoken and password is the same in the database (check if the device is active, check if refreshToken is same)

    const number = Math.floor(Math.random() * 5) + 1; //generate random 1-5

    let needsVerification;
    let activeSubscriptions;
    let verifyBy: string | null = null;
    if(user.status){
      needsVerification = user.status.needsVerification
      activeSubscriptions = user.status.activeSubscriptions
      verifyBy = user.status.verifyBy ?? null
    }
    // Run the full check one out of five times, when the token has no status yet, and ALWAYS while the
    // user still needs to verify (so the "verify your email" popup goes away as soon as they have)
    if(number == 3 || needsVerification == undefined || activeSubscriptions == undefined || needsVerification){

      const authService = new AuthService()
      const auths = await authService.getAuthentication({ _id:user.id || ""});
      if(auths.length != 0){

        if(user.sec != auths[0].password){
          return res.status(200).json({status:false, message: "User password changed, try again later" });
        }
        if(tokenEnded(user.iat, auths[0].sessionsEndedAt)){
          return res.status(200).json({status:false, message: "Session ended, log in again" });
        }
        if(needsVerification != false){ //this is if it is "email" or "undefined"
          // If the checkVerification is email it will check again if the email has been verified
          const isEmailVerified = await authService.isEmailVerified(user.email || "", auths[0].verifications)
          needsVerification = isEmailVerified ? false : "email";
        }
        // also check verification if the user finish subscribing
        const subscriptionService = new SubscriptionService()

        const authId = new mongoose.Types.ObjectId(user.id as string);
        activeSubscriptions = await subscriptionService.getActiveSubscription({authId, status:1})
        verifyBy = verifyEmailBy(auths[0], activeSubscriptions.length > 0)?.toISOString() ?? null
      }
      else{
        return res.status(200).json({status:false, message: "User not found" });
      }
    }

    const status = {needsVerification, activeSubscriptions:activeSubscriptions, verifyBy}
    user.status = status

    delete user.iat
    const accessToken = generateAccessToken(user);
    user.authId = user.id
    delete user.id
    delete user.sec
    res.status(200).json({status:true, accessToken, user });
  });
};



// Opened from the link in the verification email. Always answers, whatever goes wrong.
export const implementEmailVerification = async (req: AuthRequest, res: Response) => {
  try {
    const { token } = req.body;

    let decoded: any;
    try {
      decoded = jwt.verify(String(token ?? ""), config.verificationToken);
    } catch {
      return res.json({ status:false, message: "This verification link is not valid or has expired. Ask for a new verification email from your account." });
    }
    const ev = decoded?.emailVerification;
    if(!ev?.auth || !ev?.email){
      return res.json({ status:false, message: "This verification link is not valid. Ask for a new verification email from your account." });
    }

    const authService = new AuthService();
    const auths = await authService.getAuthentication({_id:ev.auth });
    if(auths.length !== 1){
      return res.json({ status:false, message:"We could not find the account this link was sent for." });
    }
    const auth = auths[0]
    if(auth.email !== ev.email){
      return res.json({ status:false, message:"This link was sent to an email address that is no longer on your account. Ask for a new verification email." });
    }

    const entry = (auth.verifications ?? []).find(v => v.type === "email" && v.value === ev.email)
    if(entry?.verifiedOn instanceof Date){
      return res.json({ status:true, message:"Your email is already verified. You can close this page.", data:{verified:true} });
    }
    // Only the newest email counts: asking for another one makes the earlier links stop working
    if(!entry || Number(entry.verifiedOn) !== Number(ev.code)){
      return res.json({ status:false, message:"This link is out of date, a newer verification email was sent to you. Please use the link in the newest email." });
    }

    const {updatedVerifications} = upsertVerification(auth.verifications ?? [], {type: "email", value: ev.email, verifiedOn: new Date()})
    const updateAuth = await authService.updateAuthentication({_id:auth._id as any},{verifications:updatedVerifications})
    if(!updateAuth){
      return res.json({ status:false, message:"We could not save your verification, please click the link in the email again." });
    }
    await welcomeAfterVerification(auth._id)
    return res.json({ status:true, message:"Your email has been verified. You can go back to Oddsplug now.", data:{verified:true} });
  }
  catch(error:any) {
    logger.error(`Error implementing email verification: ${error}`)
    res.json({status:false, message: "Something went wrong while verifying your email. Please click the link again, or contact support if it keeps happening."});
  }
};

// ================= AUTHENTICATED ROUTES ================= 

/** The welcome email: the text saved in the welcome broadcast, or a short built-in one if that record is gone. */
async function queueWelcomeEmail(auth: any) {
  const welcome = await new BroadcastService().getBroadcastById(config.welcomeBroadcastId).catch(() => null)
  if(!welcome){
    logger.error(`Welcome email: broadcast ${config.welcomeBroadcastId} not found, sending the built-in welcome text to ${auth.username}`)
  }
  const recipients = [{email:auth.email,name:auth.username,authId:String(auth._id ?? auth.id)}]
  const job = {
    batchId:"new-account-email",
    from: welcome?.from ?? "no-reply@mail.oddsplug.com",
    subject: welcome?.subject ?? "Welcome to Oddsplug",
    title:"Welcome to Oddsplug",
    body: welcome?.body ?? DEFAULT_WELCOME_BODY,
    provider: welcome?.provider ?? 2,
    broadcastId: welcome?.id,
    recipients,
    total: recipients.length,
    timestamp: new Date().toISOString(),
  };
  await publishEmailJobs('transactional', [job]);
}

/**
 * Once an address is verified: the welcome email of a password sign up that is still waiting for it.
 * Clearing the flag first makes sure it is sent once, even if the link is opened twice at the same time.
 */
async function welcomeAfterVerification(authId: any) {
  try {
    const claimed = await new AuthService().updateAuthentication({_id:authId, welcomeEmailPending:true} as any, {welcomeEmailPending:false} as any)
    if(claimed) await queueWelcomeEmail(claimed)
  } catch (error) {
    logger.error(`Could not queue the welcome email after verification of ${authId}: ${error}`)
  }
}

// Email verification limits: one email per minute, and at most 5 a day. Emails that the worker reports
// as failed do not count (see `recordVerificationDelivery`), so a bad delivery never locks a user out.
const VERIFICATION_COOLDOWN_SECONDS = 60;
const VERIFICATION_MAX_PER_DAY = 5;
const DAY_MS = 24 * 60 * 60 * 1000;

// When the user's emails in the last 24 hours were queued (oldest first)
const recentVerificationSends = (entry: any): number[] =>
  (Array.isArray(entry?.sends) ? entry.sends : [])
    .map((sentAt: any) => new Date(sentAt).getTime())
    .filter((time: number) => Number.isFinite(time) && Date.now() - time < DAY_MS)
    .sort((a: number, b: number) => a - b);

/**
 * Make a new verification code and queue the email with its link. Keeps the limits (one a minute, 5 a day).
 * Used by the "send" button and right after a password sign up.
 */
export async function queueVerificationEmail(auth: any): Promise<{ status: boolean; message: string; data: any }> {
  const authService = new AuthService();
  const email = auth.email as string
  const current = (auth.verifications ?? []).find(v => v.type === "email" && v.value === email)
  if(current?.verifiedOn instanceof Date){
    return ({ status:true, message:"Your email is already verified.", data:{state:"verified"} });
  }

  // One email at a time...
  const now = Date.now()
  const sends = recentVerificationSends(current)
  const waitSeconds = sends.length ? Math.ceil((sends[sends.length - 1] + VERIFICATION_COOLDOWN_SECONDS * 1000 - now) / 1000) : 0
  if(waitSeconds > 0){
    return ({ status:false, message:`An email was just sent. Please wait ${waitSeconds} second${waitSeconds === 1 ? "" : "s"} before asking for another one.`, data:{state:"cooldown", retryAfter:waitSeconds} });
  }
  // ...and a limited number a day
  if(sends.length >= VERIFICATION_MAX_PER_DAY){
    const retryAfter = Math.ceil((sends[0] + DAY_MS - now) / 1000)
    const hours = Math.max(1, Math.ceil(retryAfter / 3600))
    return ({ status:false, message:`We have already sent ${VERIFICATION_MAX_PER_DAY} verification emails to ${email} today. Please check your inbox and your spam/junk folder, or try again in about ${hours} hour${hours === 1 ? "" : "s"}. If this is not your email address, update it in your profile. If the problem continues, contact our support team.`, data:{state:"limit", retryAfter} });
  }

  // Keep the new code (it is also in the link) and note this send
  const verificationCode = randomInt(100000, 1000000);
  const sentAt = new Date(now)
  const newEntry = {type: "email", value: email, verifiedOn: verificationCode, sentAt, sends: [...sends.map(time => new Date(time)), sentAt], delivery: "queued"}
  const previousVerifications = auth.verifications ?? []
  const {updatedVerifications} = upsertVerification(previousVerifications, newEntry)
  const updateAuth = await authService.updateAuthentication({_id:auth._id as any},{verifications:updatedVerifications})
  if(!updateAuth){
    return ({ status:false, message:"We could not prepare the verification email. Please try again.", data:{state:"failed"} });
  }

  try {
    const emailVerificationToken = createToken("emailVerification",{auth:auth._id,email,code:verificationCode}, config.verificationToken, true)
    const confirmEmailBroadcastId = "699da1ebadf430117cc69dc4"
    const broadcastService = new BroadcastService()
    const confirmEmailBroadcast = await broadcastService.getBroadcastById(confirmEmailBroadcastId)
    if(!confirmEmailBroadcast){
      throw new Error(`the verification email template (broadcast ${confirmEmailBroadcastId}) was not found`)
    }
    const {from, subject, body: emailBody, provider} = confirmEmailBroadcast
    const recipients = [{email,name:auth.username,authId:auth.id}]
    const verificationLink = `${config.websiteURL}/verify-email/${emailVerificationToken}`
    const body = emailBody.replace(/\{\{VERIFICATION_LINK\}\}/g, verificationLink);
    const job = {
      batchId:"verification-email",
      from,
      subject,
      title:"Verify Email",
      body,
      provider,
      broadcastId:confirmEmailBroadcast.id,
      recipients,
      total: recipients.length,
      timestamp: new Date().toISOString(),
    };

    // Publishing to the rabbitMQ Queue
    await publishEmailJobs('transactional', [job]);
  }
  catch(error:any) {
    logger.error(`Verification email for ${email} was not queued: ${error?.message ?? error}`)
    // An email that was never queued must not count as sent: put the previous state back
    await authService.updateAuthentication({_id:auth._id as any},{verifications:previousVerifications})
      .catch(restoreError => logger.error(`Could not restore the verifications of ${email}: ${restoreError}`))
    return ({ status:false, message:"We could not send the verification email right now. Please try again in a few minutes.", data:{state:"failed"} });
  }

  return ({ status:true, message:`The verification email is on its way to ${email}.`, data:{state:"queued", retryAfter:VERIFICATION_COOLDOWN_SECONDS} });
}

export const sendVerificationMessage = async (req: AuthRequest, res: Response) => {
  try {
    const {verificationType} = req.body
    if(verificationType == "email"){
      return res.json(await queueVerificationEmail(req.auth));
    }
    res.json({ status:false, message:"This type of verification is not available yet." });
  }
  catch(error:any) {
    logger.error(`Error in sending verification email: ${error}`)
    res.json({status:false, message: "We could not send the verification email right now. Please try again in a few minutes."});
  }
};

// Where the user's email verification stands: used by the popup to show what happened to the email
export const verificationStatus = async (req: AuthRequest, res: Response) => {
  try {
    const auth = req.auth
    const email = auth.email as string
    const entry = (auth.verifications ?? []).find(v => v.type === "email" && v.value === email)
    const verified = entry?.verifiedOn instanceof Date
    const sends = recentVerificationSends(entry)
    const lastSend = sends.length ? sends[sends.length - 1] : 0
    const retryAfter = Math.max(0, Math.ceil((lastSend + VERIFICATION_COOLDOWN_SECONDS * 1000 - Date.now()) / 1000))

    // none: no email asked for | queued: handed to the email service | delivered | failed
    // delayed: queued a while ago and there is still no report
    let state: "verified" | "none" | "queued" | "delivered" | "failed" | "delayed" = "none"
    if(verified) state = "verified"
    else if(entry?.delivery === "delivered") state = "delivered"
    else if(entry?.delivery === "failed") state = "failed"
    else if(entry?.delivery === "queued") state = Date.now() - lastSend > 3 * 60 * 1000 ? "delayed" : "queued"

    res.json({ status:true, data:{ state, verified, email, retryAfter, sentToday: sends.length, maxPerDay: VERIFICATION_MAX_PER_DAY } });
  }
  catch(error:any) {
    logger.error(`Error reading the verification status: ${error}`)
    res.json({status:false, message: "We could not check your verification status right now."});
  }
};

// Note what the email worker reported about a verification email on the user's record.
// An email that failed is taken off the daily count, so the user can ask for another one at once.
async function recordVerificationDelivery(authId: string, email: string, delivered: boolean) {
  const authService = new AuthService()
  const auths = await authService.getAuthentication({_id:authId as any})
  if(auths.length !== 1) return
  const verifications = auths[0].verifications ?? []
  const entry = verifications.find(v => v.type === "email" && v.value === email)
  if(!entry || entry.verifiedOn instanceof Date) return

  const updated: any = { ...entry, delivery: delivered ? "delivered" : "failed" }
  if(!delivered){
    const sends = recentVerificationSends(entry).slice(0, -1) // drop the email that failed
    updated.sends = sends.map(time => new Date(time))
    if(sends.length) updated.sentAt = new Date(sends[sends.length - 1])
    else delete updated.sentAt
  }
  const {updatedVerifications} = upsertVerification(verifications, updated)
  await authService.updateAuthentication({_id:authId as any},{verifications:updatedVerifications})
}

export const logout = async (req: AuthRequest, res: Response) => {
  try {
    const auth = req.auth
    // Check for devices
    const { userAgent, IpInfo } = await createUserAgent(req);
    if ('devices' in auth) {
      let updated = false
      const devices = auth.devices?.map(device=>{
        // set the status of the device to 0
        if(device.useragent == userAgent.useragent || device.ip == userAgent.ip){
          device.status = 0
          updated = true
        }
        return device
      })
      // update the devices or append new one
      if(updated)
        auth.devices = devices
      else
        auth.devices?.push(userAgent)
    }
    else{
      auth.devices = [userAgent]
    }
    const authService = new AuthService();
    const updateAuth = await authService.updateAuthentication({_id:auth.id}, {devices:auth.devices,JWT:""});
    // console.log({updateAuth})
    res.json({ status:true, message:"logged out successfully" });      
  } 
  catch(error:any) {
    logger.error(`Error logging out: ${error}`)   
    res.json({status:false, message: `Error logging out: ${error.message}`});
  }
};


export const subscribe2Notification = async (req: AuthRequest, res: Response)=>{
  
  const subscription = req.body.subscription as INotificationSubscription
  const { arbitrageAlert } = req.body
  try{
    const auth = req.auth
    const authService = new AuthService();
    // Check for devices
    const { userAgent, IpInfo } = await createUserAgent(req);
    if ('devices' in auth) {
      let updated = false
      const devices = auth.devices?.map(device=>{
        // update the notification of the device
        if(device.useragent == userAgent.useragent || device.ip == userAgent.ip){
          device.notificationSubscription = subscription
          updated = true
        }
        return device
      })
      // update the devices or append new one
      if(updated)
        auth.devices = devices
      else
        auth.devices?.push(userAgent)
    }
    else{
      userAgent.notificationSubscription = subscription
      auth.devices = [userAgent]
    }

    const updateAuth = await authService.updateAuthentication({_id:auth.id}, {devices:auth.devices});

    // Update the  user setting
    const userSettingService = new UserSettingService()
    // Only change the alert level when one was sent (parseFloat of nothing would save NaN)
    const level = parseFloat(arbitrageAlert)
    if(Number.isFinite(level)){
      await userSettingService.updateUserSetting({authId:auth.id},{arbitrageAlert:level})
    }


    res.status(200).json({status: true, message:"successfully updated the arbitrage alert"});
  }
  catch(error){
    logger.error(`Error saving subscription : ${error}`)
    res.status(201).json({status:false, message: "Failed to update the arbitrage alert"});
  }
}



// ─── Progress messages of account emails from the Python mail worker (see consumers/progress.consumer.ts) ────

/** Save the delivery of an account email. Runs on only one API instance per message. */
export async function storeVerificationEmail(msg: any) {
  const { email, authId, status, broadcastId, batchId, messageId, provider } = msg;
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
  // An error here must be logged, never left unhandled
  try {
    await new BroadcastRecipientService().createBroadcastRecipient(createValues)
  } catch (error) {
    logger.error(`Could not save the delivery of ${email}: ${error}`)
  }
  // Keep the user's verification record in step with what happened to the email
  if(batchId === "verification-email" && authId){
    try {
      await recordVerificationDelivery(String(authId), email, status != 0)
    } catch (error) {
      logger.error(`Could not record the verification email delivery of ${email}: ${error}`)
    }
  }
}

/** Tell the user (live) whether their account email was sent. Runs on every API instance. */
export function notifyVerificationEmail(msg: any) {
  const { email, authId, status, timestamp } = msg;
  let message = `Email delivered successfully to ${email}`
  if(status == 0){
    message = `Failed to deliver email to ${email}, please ensure the email is valid and try again. Contact our support team if problem persist`
  }
  const alertType = status?"success":"error"
  // Only to that user's own room (not to every connected browser: the message has their email address)
  if(authId){
    getSocketIO().to(`auth:${authId}`).emit("global_notification", {status, message, timestamp, alertType, email, authId });
  }
}
