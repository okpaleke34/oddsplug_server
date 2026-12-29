import { Request, Response } from 'express';
import logger from '../utils/logger';
import webpush from "web-push";
import { translateBookmakerMarket,formatArbitragesForWebView, filterArbList, sportsIcons, validTimezone, DEFAULT_TIMEZONE } from "../utils/helpers";
import momentTZ from "moment-timezone";
import { isSportOn, marketDefinitionsFor, turnedOffSports } from '../services/sport.service';
import { noteMarketCodes } from '../services/missing-market-names.service';
import ArbitrageService from '../services/arbitrage.service';
import { IArbitrage } from '../infrastructure/mongodb/models/arbitrage.model';
import AuthService from '../services/authentication.service';
import config from '../utils/config';
import TelegramBot from "node-telegram-bot-api";
import { playerText, offeredOdds } from "../utils/player";
import { saveMiddleBatch } from '../services/middle.service';
const tgEscape = (text: unknown) => String(text ?? "").replace(/([_*`\[])/g, "\\$1"); // Telegram Markdown
import { AlertRule, AlertArbitrage, ruleMatches, takeHourlySlot } from '../utils/alert-rules';
import { sendPersonalTelegramAlerts } from '../services/telegram-alerts.service';
import { accessFor, arbitrageAllowed, applyAlternatives } from '../services/access.service';
import { expireAndAnnounce, noteMissingComparedBookmakers } from '../services/arbitrage-expiry.service';
import ExclusionRuleService from '../services/exclusion-rule.service';


// The live socket has no login: every connected page (visitors too) gets each message. So it carries only what
// the page needs to ask for the arbitrage through the API (which applies the viewer's access): id, sport, game type.
const liveRef = (arb: any) => ({ arbId: arb.arbId, sport: arb.sport, gameType: arb.gameType })
// Live updates go out under "live:<room>" (such as "live:football-prematch"). Pages from before this change
// listen to "<room>" and add msg.data to their list as a whole arbitrage, so the short "new" and "update"
// messages are sent only under the new name. "remove" (a list of ids, as before) still goes under both.
const LIVE = (room: string) => `live:${room}`

// Tell the users whose alert rules (or, with no rules, their "alert at %" level) match this arbitrage.
// Returns counts so the caller can log them.
// `textFor` (optional) writes the title and body for the arbitrage as one user sees it (their site of a group,
// times in their own time zone)
export const sendNotificationService = async (title: string, body: string, arb: AlertArbitrage, url = "https://oddsplug.com", textFor?: (arb: any, timezone: string) => { title: string; body: string })=>{
    try{
      const authService = new AuthService();
      const devices = await authService.getAlertDevices();
      const nowMs = Date.now()
      // only users who see every bookmaker of the arbitrage (their regions, turned-off list, borrowed)
      const accesses = await Promise.all(devices.map((d) => accessFor(d.settings, d.plans)))
      // the arbitrage as each user sees it (SportyBet shown as Football.com for those who use it); none = not for them
      const mine = devices.map((_d, i) => arb.bookmakers.length === 0 ? arb : applyAlternatives([arb], accesses[i].aliases)[0])
      const seen = devices.map((_d, i) => arb.bookmakers.length === 0 || (!!mine[i] && arbitrageAllowed(arb.bookmakers, accesses[i].allowed)))
      const targets = devices.filter((d, i) => {
        if (!seen[i]) return false
        // not a sport they turned off (a test notification has no bookmakers and goes to everyone)
        if (arb.bookmakers.length > 0 && turnedOffSports(d.settings).includes(arb.sport)) return false
        if(d.alertRules.length > 0){
          const matched = d.alertRules.find((rule: AlertRule) => ruleMatches(rule, arb, d.timezone, nowMs))
          // the hourly limit is only counted for a rule that matched
          return !!matched && takeHourlySlot(`${d.authId}:${matched.id}`, matched.maxPerHour ?? null, nowMs)
        }
        // no rules: the old behaviour, an alert level in settings (100 = off)
        return d.arbitrageAlert !== null && d.arbitrageAlert < 100 && d.arbitrageAlert <= arb.arbPercentage
      })
      if(targets.length == 0){
        return {status:true, message: "No user found to send the notification", sent:0, failed:0, removed:0}
      }
      if (!textFor) return await deliverPush(targets, title, body, url)
      // one message per wording (most users share one)
      const byText = new Map<string, { title: string; body: string; targets: typeof targets }>()
      targets.forEach((t) => {
        const d = devices[devices.indexOf(t)]
        const text = textFor(mine[devices.indexOf(t)] ?? arb, validTimezone(d?.settings?.timezone) ?? DEFAULT_TIMEZONE)
        const key = `${text.title}|${text.body}`
        const entry = byText.get(key) ?? { ...text, targets: [] as typeof targets }
        entry.targets.push(t)
        byText.set(key, entry)
      })
      const totals = { status: true, message: "Notification sent.", sent: 0, failed: 0, removed: 0 }
      for (const entry of byText.values()) {
        const r: any = await deliverPush(entry.targets, entry.title, entry.body, url)
        totals.sent += r.sent ?? 0; totals.failed += r.failed ?? 0; totals.removed += r.removed ?? 0
      }
      return totals
    }
    catch(error){
      logger.error(`Error sending notification : ${error}`)
      return {status:false, message: `Failed to send notification: ${error}`};
    }
}

// Send to each device on its own so one bad device does not stop the rest; forget devices the browser says are gone
const deliverPush = async (targets: {authId: string, subscription: any}[], title: string, body: string, url: string) => {
    webpush.setVapidDetails(
        "mailto:okpaleke34.pl@gmail.com",
        config.vapid.public,
        config.vapid.private
    );
    const payload = JSON.stringify({
        title,
        body,
        icon: "https://oddsplug.com/public/icon-192x192.png",
        data: { url },
    });
    let sent = 0, failed = 0, removed = 0
    await Promise.all(targets.map(async (t) => {
        try{
            await webpush.sendNotification(t.subscription, payload)
            sent++
        }
        catch(error: any){
            if(error?.statusCode === 404 || error?.statusCode === 410){
                removed++
                try{ await new AuthService().removeDeadSubscription(t.authId, t.subscription?.endpoint) }
                catch(e){ logger.error(`Could not remove a dead push subscription: ${e}`) }
            }
            else{
                failed++
                logger.error(`Push to a device failed: ${error?.statusCode ?? ''} ${error?.body ?? error}`)
            }
        }
    }))
    logger.info(`Push sent to ${sent} device(s), ${failed} failed, ${removed} removed`)
    return { status: true, message: "Notification sent.", sent, failed, removed };
}

// "Send me a test" from the website: only this user's own devices
export const sendTestPush = async (authId: any) => {
    const devices = await new AuthService().getAlertDevices(authId)
    if(devices.length == 0){
        return { status: false, message: "No device of yours has notifications turned on (or your plan has ended).", sent: 0, failed: 0, removed: 0 }
    }
    return await deliverPush(devices, "Oddsplug test alert", "Notifications are working on this device.", "https://oddsplug.com/account/bet-settings")
}

// Push for a new (or returning) arbitrage. Whether a user gets it is decided by their own alert rules,
// so it is not held back by the 2% Telegram level; 1xBet arbitrages are still never announced.
// The home page already lists arbitrages by sport and game type; `arb` tells it which one to show first
export const arbitrageLink = (arb: any) => {
    const params = new URLSearchParams({
        sport: String(arb.sport),
        type: String(arb.gameType).toLowerCase(),
        arb: String(arb.arbId),
        utm_source: "push",
        utm_medium: "notification",
    })
    return `https://oddsplug.com/?${params.toString()}`
}

// End of a push alert's title: " • Live", or the start in the user's time zone (" • 28 Dec, 18:30");
// nothing when the start time is unknown
export const startText = (arb: any, timezone: string) => {
    if (String(arb?.gameType).toLowerCase() === 'live') return ' • Live'
    const start = Number(arb?.startAtTimestamp ?? arb?.startAt)
    if (!Number.isFinite(start) || start <= 0) return ''
    return ` • ${momentTZ.unix(start).tz(timezone).format('D MMM, HH:mm')}`
}

const pushArbitrage = async (arb: any, emitStatus = 'new') => {
    // each connected user's own Telegram alert (their regions, rules and plan); not awaited, never throws
    sendPersonalTelegramAlerts(arb, emitStatus)
    const textFor = (a: any, timezone: string = DEFAULT_TIMEZONE) => ({
        title: `${a.arbPercentage}% • ${a.sport} arbitrage${startText(a, timezone)}`,
        body: `${a.bookmakers[0]?.teams ?? ""} · ${a?.market?.name ?? a.marketCode}${playerText(a) ? ` · ${playerText(a)}` : ""} · ${a.bookmakers.map((b: any) => b.bookmaker).join(" + ")}`,
    })
    const { title, body } = textFor(arb)
    return await sendNotificationService(title, body, {
        arbPercentage: Number(arb.arbPercentage),
        sport: arb.sport,
        gameType: arb.gameType,
        startAt: arb.startAtTimestamp ?? arb.startAt,
        bookmakers: arb.bookmakers,
    }, arbitrageLink(arb), (a, timezone) => textFor({ ...arb, bookmakers: a.bookmakers }, timezone))
}

export const sendNotification = async (req: Request, res: Response)=>{
    const title = "Test Notification"
    const body = "This is a test notification"
    const result = await sendNotificationService(title,body, {arbPercentage: 99, sport: "Football", gameType: "Prematch", bookmakers: []}) // matches anyone whose alerts allow 99%
    res.status(200).json(result)
}

const sendTelegramArbMessage = async (chatId: number, message: string) => {
    try{
        const bot = new TelegramBot(config.telegramBotToken);
        return await bot.sendMessage(chatId, message, {parse_mode: 'Markdown', reply_markup: {
            inline_keyboard: [[
            { text: "View at Oddsplug Website 🌐", url: "https://oddsplug.com/?utm_source=telegram&utm_medium=bot&utm_campaign=arbitrage_alert" }
            ]]
        }});
    }
    catch(error){
        // Callers do not wait for this, so it must not throw
        logger.error(`Error sending Telegram arbitrage message: ${error}`)
        return null
    }
}

// If post arbitrage, it will send the arbitrage to the client
// If already there, delete the value of scanned_at from the req.body enter a value for updated_at
export const postArbitrage = async (req: Request, res: Response)=>{

    try{
        
        // console.log("BODY:",req.body.data,"\n\n")
        const data = JSON.parse(req.body.data)
        // console.log(data,"\n\n") 
        
        // req.body.bookmakers = JSON.parse(req.body.bookmakers)
        /*
         * In revisiting a match, the python code will fetch all status with 1, then it will group them by match_id
         * It will visit each match_id group(All bookmakers that are involved in the group and the matches) and list all the arbitrages in the match group 
         * Then it will start comparison with  what it fetched from online db, 
         * 1.(Check for new arbitrage) It will loop through the new arbitrage and check if there is arb_id that is different from the one in the db. If it is, then it will post it to the db
         * 2.(Check for updated arbitrage) It will loop through the db arbitrage and check if there is arb_id that is the same as the one in the new arbitrage. If it is, then it will check if the hash is the same,(hash contains the odds so if there is different odds, it will be different) it will ignore it, if it is different it will post it online as an update
         * While searching in part 2, if it didnt find the arbitrage in new arbitrage it means it does not exist anymore, then it will send an API post to change the status to 0, and emit to the front end to remove it.
         * 
         * 
        */
       
        // Check if arbitrage is in exclusion list
        const exclusionRuleService = new ExclusionRuleService();
        const exclusionRules = await exclusionRuleService.getExclusionRule({status:1});
        const rules = exclusionRules.map((exclusionRule) => exclusionRule.rule);

        const { validArbitrages, rejectedArbitrages, rejectedArbitragesIds } = filterArbList([data], rules);
        if(rejectedArbitrages.length > 0){
            // If the arbitrage is in the exclusion list, ignore it
            res.send({status:true,message:`Arbitrage in exclusion list.`})
            return
        }
        /**
         * STEPS
         * 1. Check if the arbitrage already exist in the database using the arbId
         * 2. If it exists, check the status, if the status is 2, ignore it, if the status is -1,0,1 increment the history update it and set the status to 1
         */
        const arbitrageService = new ArbitrageService();
        let postedArbitrage = {} as IArbitrage
        // let postedArbitrage = {} as any
        let message = ""
        let emitStatus = ""
        let expiredUpdate = false
        // Check if the arbitrage already exist in the database
        // getDetailedArbitrages, because getActiveArbitrages leaves out the history
        const foundArbitrages = await arbitrageService.getDetailedArbitrages({sport:data.sport,gameType:data.gameType,arbId:data.arbId});
        if(foundArbitrages.length > 0){
            const foundArbitrage = foundArbitrages[foundArbitrages.length - 1]
            if(foundArbitrage.status === 2){
                // If the arbitrage is marked as 2(invalid by admin), ignore it
                // logger.info({status:false,message:`Arbitrage marked as invalid by admin. Arbitrage: ${data}\n`})
                res.send({status:true,message:`Arbitrage marked as invalid by admin.`})
                return
            }
            else{
                
                if(foundArbitrage.status === -1){
                    // If the arbitrage has expired and it is being updated, set the flag to true
                    expiredUpdate = true
                }
                // Update the arbitrage and increment the history
                const newHistory = {scannedAt:foundArbitrage.lastScannedAt,bookmakers:foundArbitrage.bookmakers,arbPercentage:foundArbitrage.arbPercentage,scanId:foundArbitrage.lastScanId}
                data.scanId = foundArbitrage.scanId
                data.verified = foundArbitrage?.verified ? foundArbitrage.verified : 0 // retain the verified status
                data.firstScannedAt = foundArbitrage.firstScannedAt
                if(foundArbitrage.history){
                    data.history = [...foundArbitrage.history,newHistory]
                }
                else{
                    data.history = [newHistory]
                }
                data.status = 1
                // console.log({foundArbitrage,data}, foundArbitrage._id?.toString())
                const updated = await arbitrageService.updateArbitrage({"_id":foundArbitrage._id},data)
                if(updated){
                    // If the arbitrage is updated successfully, set the message and emit status
                    postedArbitrage = updated
                    message = "Arbitrage updated successfully"
                    emitStatus = "update"
                }
                else{
                    res.send({status:false,message:"Could not update arbitrage"})
                    return
                }
            }
        }
        else{
            // If the arbitrage does not exist in the database, create it
            postedArbitrage = await arbitrageService.createArbitrage(data)
            message = "Arbitrage posted successfully"
            emitStatus = "new"
        }
        // Fetch the market definitions
        const marketDefinitions = await marketDefinitionsFor(data.sport);
        noteMarketCodes(data.sport, [data.marketCode], marketDefinitions) // a code without a name: counted for Admin -> Sports
        if (marketDefinitions) {
            // Format the arbitrage for the web view and send it to the client
            const postReadyArbitrage = formatArbitragesForWebView([postedArbitrage],marketDefinitions)[0]
            // a sport that is off for everyone: saved, but no live update and no alerts
            if (await isSportOn(postReadyArbitrage.sport)) {
                const io = res.locals.socket_io
                const emitTo = `${postReadyArbitrage.sport}-${postReadyArbitrage.gameType}`.toLowerCase()
            
                const emitAll = `All-${postReadyArbitrage.gameType}`.toLowerCase()
                // console.log({emitTo})
                io.emit(LIVE(emitTo), {status:emitStatus,data:liveRef(postReadyArbitrage)});
                io.emit(LIVE(emitAll), {status:emitStatus,data:liveRef(postReadyArbitrage)}); // Emit to all sports

    const bookmakersListLowercase = postReadyArbitrage.bookmakers.map(bookmaker => 
        bookmaker.bookmaker.toLowerCase()
    );

    const is1xBetPresent = bookmakersListLowercase.includes('1xbet');
	

                if((emitStatus === "new" || expiredUpdate) && !is1xBetPresent){
                    await pushArbitrage(postReadyArbitrage, emitStatus)
                }
                // Telegram: the arbitrage is > 2.0% and it is new or an expired arbitrage being updated and 1xbet is not one of the bookmakers
                if(postReadyArbitrage.arbPercentage >= 2.0 && (emitStatus === "new" || expiredUpdate) && !is1xBetPresent){

                    const TG_TITLE = emitStatus === "new" ? "🆕 New Arbitrage Opportunity 🆕" : "♻️ Updated Arbitrage Opportunity ♻️";
                    const telegramMessage = `*${TG_TITLE}*\n*Profit*: ${postReadyArbitrage.arbPercentage}%\n*Market*: ${postReadyArbitrage?.market?.name}\n${playerText(postReadyArbitrage) ? `*Player*: ${tgEscape(playerText(postReadyArbitrage))}\n` : ""}*Sport*: ${sportsIcons[postReadyArbitrage.sport] ?? ""} ${postReadyArbitrage.sport}\n*Bookmakers*:\n${postReadyArbitrage.bookmakers.map((bookmaker) =>{
                        // Convert bookmaker.odds object to "key value | key value" format
                        const oddsString = offeredOdds(bookmaker.odds)
                        .map(([key, value]) => `*${key}* (${value})`).join(' | ');
                        return `• *${bookmaker.bookmaker}*: ${oddsString}`;
                    }).join('\n')}`;
                    // \n[View at Oddsplug Website](https://oddsplug.com)

                    sendTelegramArbMessage(-1001901311412, telegramMessage);
                }
            }

            //Return 
            res.send({status:true,message})
        }
        else{
            res.send({status:false,data:{message:"Market Definitions not found"}})
        }
            

        // Handle posting arbitrage to database, the fetch all the arbitrage and send it to the client
        // It will not get all the data from database, if it posted an arbitrage of football live, it will only send football live and send the new arbitrage data
        // At the client side, it will check if the arbitrage is already in the list, if it is, it will update it, if not, it will add it to the list in the state
        // at client, it will only update the state if the sports and isLive condition is matched
       
        // const io = res.locals.socket_io
        // io.emit('chat message', "hii from get request"); // Broadcast the message to all connected clients

        // io.emit("football-prematch", "This is football Prematch"); // Broadcast the message to all connected clients
        // io.emit("football-live", "This is football Live"); 
        // io.emit("tennis-prematch", "This is Tennis Prematch");
    }
    catch(err){
        // logger.error(`Error Posting Arbitrage: ${err} -> ${JSON.stringify(req.body)}`)
        logger.error(`Error Posting Arbitrage: ${err}`)
        res.status(500).send({status:false,message:`Error Posting Arbitrage: ${err}`})
    }
}

// =============================================================================================
// Batch endpoint for the engine (ARB_POST_MODE=batch)
//
//   POST /v1/bot/post-arbitrages
//   body (form field "data", JSON string):
//   {
//     "matchId":  "Arsenal_Chelsea_1800000000",
//     "sport":    "Football",
//     "gameType": "prematch" | "live",
//     "scanId":   "ABCD15051226NP",
//     "arbitrages": [ <same object the engine sends to /v1/bot/post-arbitrage>, ... ]
//   }
//
// The list is COMPLETE for that match: active arbs of the match that are not in it (or that are now
// excluded by a rule) are expired (status -1) and removed from the browser. An empty list expires
// every active arb of the match.
//
// Differences from postArbitrage (one arb per request):
//   - exclusion rules and market definitions are read ONCE per batch
//   - all existing arbs are found with ONE query ($in on arbId)
//   - unchanged arbs (same hash, still active) only get lastScannedAt/lastScanId:
//     no history entry, no socket emit (arbId is stable now, so every scan re-posts live arbs)
//   - one bad arb does not stop the rest of the batch (it is counted in "failed")
//   - Telegram / push rules are those of postArbitrage: new (or status -1 and back) arb >= 2.0% without 1xBet
// =============================================================================================

export const postArbitrages = async (req: Request, res: Response) => {
    try {
        const batch = JSON.parse(req.body.data)
        const { matchId, sport, gameType, scanId } = batch
        // A missing list must not be read as an empty one: that would expire the whole match
        if (!matchId || !sport || !gameType || !Array.isArray(batch.arbitrages)) {
            res.status(400).send({ status: false, message: "matchId, sport, gameType and arbitrages (array) are required" })
            return
        }
        const arbitrages: any[] = batch.arbitrages
        if (!Array.isArray(batch.comparedBookmakers) || batch.comparedBookmakers.length === 0) {
            noteMissingComparedBookmakers(sport) // logged at most every 10 minutes
        }

        const io = res.locals.socket_io
        const emitTo = `${sport}-${gameType}`.toLowerCase()
        const emitAll = `All-${gameType}`.toLowerCase()

        // 1. Exclusion rules: once per batch
        const exclusionRuleService = new ExclusionRuleService()
        const exclusionRules = await exclusionRuleService.getExclusionRule({ status: 1 })
        const rules = exclusionRules.map((exclusionRule) => exclusionRule.rule)
        const { validArbitrages } = filterArbList(arbitrages, rules)

        // 2. Market definitions: once per batch
        const marketDefinitions = await marketDefinitionsFor(sport)
        if (!marketDefinitions) {
            logger.error(`postArbitrages: market definitions not found for ${sport}`)
        }
        noteMarketCodes(sport, validArbitrages.map((a) => a.marketCode), marketDefinitions) // codes without a name, for Admin -> Sports
        // a sport that is off for everyone: its arbs are saved, but no live updates and no alerts
        const sportOn = await isSportOn(sport)

        // 3. Existing arbs for this batch: one query
        // getDetailedArbitrages, because getActiveArbitrages leaves out the history
        const arbitrageService = new ArbitrageService()
        const arbIds = validArbitrages.map((a) => a.arbId)
        const existing = arbIds.length
            ? await arbitrageService.getDetailedArbitrages({ sport, gameType, arbId: { $in: arbIds } })
            : []
        const existingById = new Map<string, IArbitrage>()
        for (const found of existing) existingById.set(found.arbId, found) // last one wins, like foundArbitrages[length - 1]

        const counts = { created: 0, updated: 0, unchanged: 0, ignored: 0, expired: 0, failed: 0 }

        // 4. Create / update each arb
        for (const data of validArbitrages) {
            try {
                const found = existingById.get(data.arbId)
                let postedArbitrage: IArbitrage | null = null
                let emitStatus = ""
                let expiredUpdate = false

                if (found) {
                    if (found.status === 2) {
                        counts.ignored++ // marked invalid by admin
                        continue
                    }
                    if (found.status === 1 && found.hash === data.hash) {
                        // Same odds, still active: just record that it was seen again
                        await arbitrageService.updateArbitrage(
                            { _id: found._id },
                            { lastScannedAt: data.lastScannedAt, lastScanId: data.lastScanId }
                        )
                        counts.unchanged++
                        continue
                    }
                    expiredUpdate = found.status === -1
                    const newHistory = {
                        scannedAt: found.lastScannedAt,
                        bookmakers: found.bookmakers,
                        arbPercentage: found.arbPercentage,
                        scanId: found.lastScanId,
                    }
                    data.scanId = found.scanId
                    data.verified = found?.verified ? found.verified : 0
                    data.firstScannedAt = found.firstScannedAt
                    data.history = found.history ? [...found.history, newHistory] : [newHistory]
                    data.status = 1
                    postedArbitrage = await arbitrageService.updateArbitrage({ _id: found._id }, data)
                    if (!postedArbitrage) {
                        logger.error(`postArbitrages: could not update ${data.arbId}`)
                        counts.failed++
                        continue
                    }
                    emitStatus = "update"
                    counts.updated++
                } else {
                    postedArbitrage = await arbitrageService.createArbitrage(data)
                    existingById.set(data.arbId, postedArbitrage) // the same arbId twice in a batch is created once
                    emitStatus = "new"
                    counts.created++
                }

                if (!marketDefinitions || !postedArbitrage || !sportOn) continue
                const postReadyArbitrage = formatArbitragesForWebView([postedArbitrage], marketDefinitions)[0]
                io.emit(LIVE(emitTo), { status: emitStatus, data: liveRef(postReadyArbitrage) })
                io.emit(LIVE(emitAll), { status: emitStatus, data: liveRef(postReadyArbitrage) })

                // Telegram / push: unchanged rules (every new or expired-and-back arb >= 2.0%, no 1xBet)
                const is1xBetPresent = postReadyArbitrage.bookmakers
                    .map((bookmaker) => bookmaker.bookmaker.toLowerCase())
                    .includes("1xbet")
                if ((emitStatus === "new" || expiredUpdate) && !is1xBetPresent) {
                    await pushArbitrage(postReadyArbitrage, emitStatus)
                }
                if (postReadyArbitrage.arbPercentage >= 2.0 && (emitStatus === "new" || expiredUpdate) && !is1xBetPresent) {

                    const TG_TITLE = emitStatus === "new" ? "🆕 New Arbitrage Opportunity 🆕" : "♻️ Updated Arbitrage Opportunity ♻️"
                    const telegramMessage = `*${TG_TITLE}*\n*Profit*: ${postReadyArbitrage.arbPercentage}%\n*Market*: ${postReadyArbitrage?.market?.name}\n${playerText(postReadyArbitrage) ? `*Player*: ${tgEscape(playerText(postReadyArbitrage))}\n` : ""}*Sport*: ${sportsIcons[postReadyArbitrage.sport] ?? ""} ${postReadyArbitrage.sport}\n*Bookmakers*:\n${postReadyArbitrage.bookmakers.map((bookmaker) => {
                        const oddsString = offeredOdds(bookmaker.odds)
                            .map(([key, value]) => `*${key}* (${value})`).join(" | ")
                        return `• *${bookmaker.bookmaker}*: ${oddsString}`
                    }).join("\n")}`
                    sendTelegramArbMessage(-1001901311412, telegramMessage)
                }
            } catch (err) {
                counts.failed++
                logger.error(`postArbitrages: ${data.arbId} of match ${matchId} failed: ${err}`)
            }
        }

        // 5. Expire active arbs of this match that are no longer found, or are now excluded
        const keepIds = new Set(validArbitrages.map((a) => a.arbId))
        const stillActive = await arbitrageService.getActiveArbitrages({ sport, gameType, matchId, status: 1 })
        const compared = new Set(
            (Array.isArray(batch.comparedBookmakers) ? batch.comparedBookmakers : []).map((b: string) => b.toLowerCase())
        )
        const gone = stillActive.filter((a) =>
            !keepIds.has(a.arbId) &&
            a.bookmakers.every((b) => compared.has(b.bookmaker.toLowerCase()))
        )
        // Same update and browser message as the stale arbitrage job
        counts.expired = await expireAndAnnounce(io, gone, { lastScanId: scanId })

        res.send({ status: true, message: "Batch processed", ...counts })
    } catch (err) {
        logger.error(`Error Posting Arbitrages batch: ${err}`)
        res.status(500).send({ status: false, message: `Error Posting Arbitrages batch: ${err}` })
    }
}

// =============================================================================================
// Middles from the engine
//
//   POST /v1/bot/post-middles   (same bot login and format as post-arbitrages: form field "data", a JSON string)
//   { matchId, sport, gameType, scanId, comparedBookmakers: [...], middles: [ ... ] }
//
// The list is COMPLETE for that match (an empty list is valid). Active middles of the match that are not in it
// expire, but only when every bookmaker of the middle is in comparedBookmakers.
// Only middleType "positive" and "negative" are accepted: any other middle is rejected with its reason in
// "errors", and the rest of the request is still saved. Exclusion rules and sport switches are those of
// arbitrages. No Telegram or push.
// =============================================================================================
export const postMiddles = async (req: Request, res: Response) => {
    try {
        let batch: any
        try { batch = typeof req.body?.data === "string" ? JSON.parse(req.body.data) : req.body?.data } catch { batch = null }
        if (!batch || typeof batch !== "object") {
            res.status(400).send({ status: false, message: "data must be a JSON string" })
            return
        }
        const { matchId, sport, gameType } = batch
        // A missing list must not be read as an empty one: that would expire the whole match
        if (!matchId || !sport || !gameType || !Array.isArray(batch.middles)) {
            res.status(400).send({ status: false, message: "matchId, sport, gameType and middles (array) are required" })
            return
        }
        if (!Array.isArray(batch.comparedBookmakers) || batch.comparedBookmakers.length === 0) {
            noteMissingComparedBookmakers(sport)
        }
        const rules = (await new ExclusionRuleService().getExclusionRule({ status: 1 })).map((r) => r.rule)
        const definitions = await marketDefinitionsFor(sport)
        const codes = batch.middles.flatMap((m: any) => (Array.isArray(m?.bookmakers) ? m.bookmakers.map((b: any) => b?.marketCode) : []))
        noteMarketCodes(sport, codes, definitions) // both bets' codes: they differ
        const sportOn = await isSportOn(sport)
        const result = await saveMiddleBatch(batch, res.locals.socket_io, rules, sportOn)
        if (result.rejected) logger.warn(`postMiddles: ${result.rejected} middle(s) of ${matchId} rejected: ${result.errors.map((e) => e.error).slice(0, 3).join("; ")}`)
        res.send({ status: true, message: "Middles processed", ...result })
    } catch (err: any) {
        logger.error(`Error Posting Middles: ${err?.message ?? err}`)
        res.status(500).send({ status: false, message: `Error Posting Middles: ${err?.message ?? err}` })
    }
}

export const updateArbitrage = async (req: Request, res: Response)=>{
    // try{
    //     req.body.bookmakers = JSON.parse(req.body.bookmakers)
    //     let findArb = await Arbitrage.findOne({where:{arb_id:req.body.arb_id}})
    //     if(findArb){
    //         delete req.body.scanned_at
    //         let histories = JSON.parse(findArb.history)
    //         histories.push({"updated_at":findArb.updated_at,"bookmakers":JSON.parse(findArb.bookmakers)})
    //         req.body.history = histories
    //         Arbitrage.update(req.body,{where:{arb_id:req.body.arb_id}})
    //         .then(async arb_up =>{
    //             console.log("Updated Arbitrage")
    //             if(arb_up){
    //                 let arb = await Arbitrage.findOne({where:{arb_id:req.body.arb_id}})
    //                 // console.log(arb)
    //                 arb = formatArbitragesForWebView([arb.dataValues])[0]
    //                 const io = res.locals.socket_io

    //                 let emitTo = `${arb.sports}-${arb.game_type}`.toLowerCase()
    //                 io.emit(emitTo, {status:"update",data:arb});
    //                 res.send({status:true,message:"Arbitrage updated successfully"})
    //             }
    //         })
    //         .catch(err=>{
    //             console.log(err)
    //             res.status(500).send({status:false,message:`Internal Server Error while updating arbitrage ${err}`})
    //         })
    //     }
    //     else{
    //         Arbitrage.create(req.body)
    //         .then(arb =>{
    //             console.log("Posted Arbitrage")
    //             if(arb){
    //                 arb = formatArbitragesForWebView([arb.dataValues])[0]
    //                 const io = res.locals.socket_io
    //                 let emitTo = `${arb.sports}-${arb.game_type}`.toLowerCase()
    //                 io.emit(emitTo, {status:"new",data:arb});
    //                 res.send({status:true,message:"Arbitrage posted successfully"})
    //             }
    //         })
    //         .catch(err=>{
    //             console.log(err)
    //             res.status(500).send({status:false,message:`Internal Server Error while posting arbitrage ${err}`})
    //         })
    //     }
    // }
    // catch(err){
    //     console.log(`Error Posting Arbitrage: ${err} -> ${JSON.stringify(req.body)}`)
    //     res.status(500).send({status:false,message:`Error Posting Arbitrage: ${err}`})
    // }
}

export const removeArbitrage = async (req: Request, res: Response)=>{
    try{
        const data = JSON.parse(req.body.data)
        const {arbIdDict, status} = data
        // const allArbIds = Object.values(arbIdDict).flat()

        const io = res.locals.socket_io
        const errors: any[] = [];
        const arbitrageService = new ArbitrageService();


        await Promise.all(Object.entries(arbIdDict).map(async ([key, value]) => {
            try {
                const condition = { arbId: { $in: value } }
                const newValueUpdate = { status }
                const result = await arbitrageService.updateManyArbitrage(condition, newValueUpdate)
                if (result === null) {
                    throw new Error(`Error removing arbitrage for ${key}`);
                }

                const emitTo = key.toLowerCase();
                io.emit(emitTo, { status: "remove", data: value }); // old pages
                io.emit(LIVE(emitTo), { status: "remove", data: value });
                // Emit to all sports
                const keySplitArr = key.split("-")
                const gameType = keySplitArr[keySplitArr.length - 1]
                const emitAll = `All-${gameType}`.toLowerCase()
                io.emit(emitAll, {status:"remove",data:value}); // Emit to all sports (old pages)
                io.emit(LIVE(emitAll), {status:"remove",data:value});
            } catch (err) {
                errors.push(err);
                // Continue to the next iteration
            }
        }));
        
        if (errors.length > 0) {
            logger.error(`Errors occurred while removing arbitrage: ${errors}`);
            res.status(500).send({ status: false, message: "Errors occurred while removing arbitrage", errors });
        } else {
            res.send({ status: true, message: "Arbitrage remove successfully" });
        }
    }
    catch(err){
        logger.error(`Error Removing Arbitrage: ${err}`)
        res.status(500).send({status:false,message:`Error Removing Arbitrage: ${err}`})
    }

}

export const sendTelegramMessage = async (req: Request, res: Response)=>{
    try{
        const data = JSON.parse(req.body.data)
        const {chatId, message} = data
        const bot = new TelegramBot(config.telegramBotToken);
        // Send text as it is: JSON.stringify on a string adds quotes and turns line breaks into "\n".
        // Telegram refuses more than 4096 characters in one message, so cut a very long one.
        const text = typeof message === "string" ? message : JSON.stringify(message, null, 2)
        const result = await bot.sendMessage(chatId, text.length > 4096 ? `${text.slice(0, 4090)}\n…` : text);
        if(result){
            res.send({status:true,message:"Telegram message sent successfully"})
        }
        else{
            res.send({status:false,message:"Error sending Telegram message"})
        }
    }
    catch(err){
        logger.error(`Error Sending Telegram Message: ${err}`)
        res.status(500).send({status:false,message:`Error Sending Telegram Message: ${err}`})
    }
}
