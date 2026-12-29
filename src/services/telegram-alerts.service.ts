import TelegramBot from 'node-telegram-bot-api';
import AuthenticationModel from '../infrastructure/mongodb/models/authentication.model';
import config from '../utils/config';
import logger from '../utils/logger';
import { sportsIcons } from '../utils/helpers';
import { arbPlayer, playerText, offeredOdds } from '../utils/player';
import { accessFor, arbitrageAllowed, applyAlternatives, fromPlanRows } from './access.service';
import { findBookmaker } from './catalog.service';
import { AlertRule, ruleMatches, takeHourlySlot } from '../utils/alert-rules';
import { DEFAULT_REGION } from './catalog.service';
import { turnedOffSports } from './sport.service';

const DEFAULT_LEVEL = 2.0; // a connected user who never set an alert level gets what the group got: 2% and up
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
const escape = (text: unknown) => String(text ?? '').replace(/([_*`\[])/g, '\\$1'); // Telegram Markdown

/** Everyone who connected Telegram, with what is needed to decide (settings and running plans). */
async function connectedUsers() {
  return AuthenticationModel.aggregate([
    { $match: { telegramChatId: { $nin: [null, ''] }, role: { $in: ['user', 'affiliate', 'admin', 'super_admin', 'root'] } } },
    { $lookup: { from: 'user_settings', localField: '_id', foreignField: 'authId', as: 'settings' } },
    { $unwind: '$settings' },
    {
      $lookup: {
        from: 'subscriptions',
        let: { authId: '$_id' },
        pipeline: [
          { $match: { $expr: { $eq: ['$authId', '$$authId'] }, status: 1, endDate: { $gte: new Date() } } },
          { $lookup: { from: 'plans', localField: 'planId', foreignField: '_id', as: 'plan' } },
          { $project: { region: { $ifNull: ['$region', DEFAULT_REGION] }, endDate: 1, durationInDays: { $ifNull: [{ $arrayElemAt: ['$plan.durationInDays', 0] }, 0] } } },
        ],
        as: 'plans',
      },
    },
    { $project: { telegramChatId: 1, settings: 1, plans: 1 } },
  ]);
}

/** Does this user want an alert for this arbitrage (their alert rules, else their alert level)? */
function wants(settings: any, authId: string, arb: any) {
  const rules: AlertRule[] = Array.isArray(settings?.alertRules) ? settings.alertRules : [];
  const tz = typeof settings?.timezone === 'string' ? settings.timezone : 'UTC';
  const pct = Number(arb.arbPercentage);
  const summary = { arbPercentage: pct, sport: arb.sport, gameType: arb.gameType, startAt: arb.startAtTimestamp ?? arb.startAt, bookmakers: arb.bookmakers };
  if (rules.length) {
    const matched = rules.find((r) => ruleMatches(r, summary, tz));
    return !!matched && takeHourlySlot(`tg:${authId}:${matched.id}`, matched.maxPerHour ?? null);
  }
  const level = Number(settings?.arbitrageAlert);
  return pct >= (Number.isFinite(level) && level < 100 ? level : DEFAULT_LEVEL);
}

const siteLink = (arb: any) => `https://oddsplug.com/?sport=${encodeURIComponent(arb.sport)}&type=${String(arb.gameType).toLowerCase()}&arb=${encodeURIComponent(arb.arbId)}&utm_source=telegram&utm_medium=personal`;

/** Subscribers: the full alert, with a button per bookmaker showing its odds and opening its site. */
export function richMessage(arb: any, emitStatus: string) {
  const head = emitStatus === 'new' ? '🆕 New arbitrage' : '♻️ Arbitrage is back';
  const player = arbPlayer(arb.bookmakers);
  const lines = arb.bookmakers.map((b: any) => {
    const odds = offeredOdds(b.odds).map(([k, v]) => `${escape(k)} ${v}`).join(' · ');
    // a player arbitrage: this bookmaker's own spelling of the player, so it can be found there
    const spelling = player && b.player?.name && b.player.name !== player.name ? ` _(${escape(b.player.name)})_` : '';
    return `• *${escape(b.bookmaker)}*: ${escape(b.market)} @ *${b.odd}*${odds ? ` (${odds})` : ''}${spelling}${b.alternativeOf ? ` _(odds read at ${escape(b.alternativeOf)}, check before you bet)_` : ''}`;
  });
  const text = `*${head}: ${arb.arbPercentage}%*\n${sportsIcons[arb.sport] ?? ''} ${escape(arb.sport)} · ${escape(arb.tournament ?? '')}\n*${escape(arb.bookmakers[0]?.teams ?? '')}*\n*Market*: ${escape(arb?.market?.name ?? arb.marketCode)}\n${player ? `*Player*: ${escape(playerText(arb))}\n` : ''}*Starts*: ${escape(arb.startAt)}\n\n${lines.join('\n')}`;
  const buttons = arb.bookmakers.map((b: any) => {
    const listed = findBookmaker(b.bookmaker);
    const url = b.link || listed?.link;
    return url ? [{ text: `${b.bookmaker} · ${b.odd}`, url }] : null;
  }).filter(Boolean);
  buttons.push([{ text: 'Open in Oddsplug (calculator) 🌐', url: siteLink(arb) }]);
  return { text, buttons };
}

/** Without a running plan: the alert the public group gets today. */
export function basicMessage(arb: any, emitStatus: string) {
  const head = emitStatus === 'new' ? '🆕 New Arbitrage Opportunity 🆕' : '♻️ Updated Arbitrage Opportunity ♻️';
  const books = arb.bookmakers.map((b: any) => {
    const odds = offeredOdds(b.odds).map(([k, v]) => `*${escape(k)}* (${v})`).join(' | ');
    return `• *${escape(b.bookmaker)}*: ${odds}`;
  }).join('\n');
  const text = `*${head}*\n*Profit*: ${arb.arbPercentage}%\n*Market*: ${escape(arb?.market?.name ?? arb.marketCode)}\n${playerText(arb) ? `*Player*: ${escape(playerText(arb))}\n` : ''}*Sport*: ${sportsIcons[arb.sport] ?? ''} ${escape(arb.sport)}\n*Bookmakers*:\n${books}`;
  return { text, buttons: [[{ text: 'View at Oddsplug Website 🌐', url: 'https://oddsplug.com/?utm_source=telegram&utm_medium=personal&utm_campaign=arbitrage_alert' }]] };
}

/**
 * Send each connected user their own alert for a new (or returning) arbitrage, if it is in their bookmakers
 * and their alert rules want it. Sent one by one (Telegram allows about 30 a second). Never throws.
 */
export async function sendPersonalTelegramAlerts(arb: any, emitStatus: string) {
  if (!config.telegramBotToken) return { sent: 0 };
  let sent = 0, skipped = 0, failed = 0;
  try {
    const users: any[] = await connectedUsers();
    const bot = new TelegramBot(config.telegramBotToken);
    for (const u of users) {
      try {
        if (turnedOffSports(u.settings).includes(arb.sport)) { skipped++; continue; } // a sport they turned off
        const plans = fromPlanRows(u.plans ?? []);
        const access = await accessFor(u.settings, plans);
        // the arbitrage as they see it: SportyBet shown as Football.com if that is the site they use
        const mine = applyAlternatives([arb], access.aliases)[0];
        if (!mine || !arbitrageAllowed(arb.bookmakers, access.allowed) || !wants(u.settings, String(u._id), arb)) { skipped++; continue; }
        // the full alert when the arbitrage is covered by a plan they pay for (or a borrowed bookmaker)
        const borrowedNames = access.borrowed.map((b) => b.name);
        const paid = access.allowed.filter((n) => borrowedNames.includes(n) || (findBookmaker(n)?.regions ?? []).some((r) => plans.regions.includes(r)));
        const message = plans.regions.length && arbitrageAllowed(arb.bookmakers, paid) ? richMessage(mine, emitStatus) : basicMessage(mine, emitStatus);
        await bot.sendMessage(u.telegramChatId, message.text, { parse_mode: 'Markdown', disable_web_page_preview: true, reply_markup: { inline_keyboard: message.buttons } } as any);
        sent++;
        await pause(40);
      } catch (error: any) {
        failed++;
        const code = error?.response?.statusCode ?? error?.response?.body?.error_code;
        const description = String(error?.response?.body?.description ?? error?.message ?? '');
        if (code === 403 || /chat not found|user is deactivated/i.test(description)) {
          // they blocked the bot or the chat is gone: stop trying
          await AuthenticationModel.updateOne({ _id: u._id }, { $set: { telegramChatId: '' } }).catch(() => undefined);
        } else {
          logger.error(`Personal Telegram alert failed: ${error?.message ?? error}`);
        }
      }
    }
  } catch (error: any) {
    logger.error(`Personal Telegram alerts: ${error?.message ?? error}`);
  }
  if (sent || failed) logger.info(`Personal Telegram alerts: ${sent} sent, ${failed} failed, ${skipped} not for them`);
  return { sent, skipped, failed };
}
