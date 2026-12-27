import { Request, Response } from 'express';
import crypto from 'crypto';
import TelegramBot from 'node-telegram-bot-api';
import logger from '../utils/logger';
import config from '../utils/config';
import UserSettingService from '../services/user-setting.service';
import SubscriptionService from '../services/subscription.service';
import AuthenticationModel from '../infrastructure/mongodb/models/authentication.model';
import UserSettingModel from '../infrastructure/mongodb/models/user-setting.model';
import { getCatalog, openRegions, isOpenRegion, priceFor, DEFAULT_REGION } from '../services/catalog.service';
import { accessFor, activePlansOf, BORROW_LOCK_DAYS, MAX_BORROWED } from '../services/access.service';
import { cleanupIPAddr, getIpInfo } from '../utils/helpers';

type AuthRequest = Request & { auth?: any };

const settingsOf = async (authId: any) => (await new UserSettingService().getUserSetting({ authId }))[0] as any;

// ---- Public: the regions people can choose, with their bookmakers and plan prices
export const listRegions = async (req: Request, res: Response) => {
  try {
    const regions = await openRegions();
    const plans: any[] = await new SubscriptionService().getAllActivePlans();
    // The visitor's own country, to pre-select it at sign up (only when asked: it is one IP lookup)
    let detected: string | null = null;
    if (req.query?.detect === '1') {
      const info: any = await getIpInfo(cleanupIPAddr(req)).catch(() => null);
      const code = typeof info?.countryCode === 'string' ? info.countryCode.toUpperCase() : '';
      detected = regions.some((r) => r.code === code) ? code : null;
    }
    res.json({
      status: true,
      detected,
      data: regions.map((r) => ({
        code: r.code,
        name: r.name,
        currency: r.currency,
        bookmakers: r.bookmakers.map((b) => ({ name: b.name, icon: b.icon })),
        plans: plans
          .map((p) => ({ _id: String(p._id), name: p.name, durationInDays: p.durationInDays, description: p.description, price: priceFor(p, r) }))
          .filter((p) => p.price !== null),
      })),
    });
  } catch (error: any) {
    logger.error(`listRegions: ${error.message}`);
    res.status(500).json({ status: false, message: error.message });
  }
};

/** Everything the Bet Settings "Regions and bookmakers" section shows. */
export const myAccess = async (authId: any, settings?: any) => {
  const s = settings ?? (await settingsOf(authId));
  const plans = await activePlansOf(authId);
  const access = await accessFor(s, plans);
  const { bookmakers, regions } = await getCatalog();
  const open = await openRegions();
  return {
    homeRegion: access.homeRegion,
    regions: access.regions,
    planRegions: access.planRegions,
    monthly: access.monthly,
    disabled: access.disabled,
    borrowed: access.borrowed,
    freeBorrowSlots: access.freeBorrowSlots,
    locks: access.locks,
    maxBorrowed: MAX_BORROWED,
    openRegions: open.map((r) => ({ code: r.code, name: r.name, currency: r.currency })),
    regionNames: Object.fromEntries(regions.map((r) => [r.code, r.name])),
    // every shown bookmaker with its regions, so the page can group "your regions" and "other regions"
    bookmakers: bookmakers.filter((b) => b.status === 1).map((b) => ({ name: b.name, icon: b.icon, link: b.link, regions: b.regions, group: b.group || '' })),
    // sites that show the same odds: the page shows one row per group with a choice of site
    groups: access.groups,
  };
};

export const getMyAccess = async (req: AuthRequest, res: Response) => {
  try {
    res.json({ status: true, data: await myAccess(req.auth?._id) });
  } catch (error: any) {
    logger.error(`getMyAccess: ${error.message}`);
    res.status(500).json({ status: false, message: error.message });
  }
};

// ---- Borrow a bookmaker from another region (monthly plan, up to 3; a removed one locks its slot 7 days)
export const borrowBookmaker = async (req: AuthRequest, res: Response) => {
  try {
    const authId = req.auth?._id;
    const { action, name } = req.body ?? {};
    const settings: any = await settingsOf(authId);
    if (!settings) return res.status(404).json({ status: false, message: 'Your settings were not found' });
    const access = await accessFor(settings, await activePlansOf(authId));
    const borrowed: { name: string; since: Date }[] = Array.isArray(settings.borrowedBookmakers) ? [...settings.borrowedBookmakers] : [];
    const locks = access.locks;

    if (action === 'remove') {
      if (!borrowed.some((b) => b.name === name)) return res.status(400).json({ status: false, message: 'That bookmaker is not borrowed' });
      const until = new Date(Date.now() + BORROW_LOCK_DAYS * 86400000);
      await UserSettingModel.updateOne(
        { authId },
        { $set: { borrowedBookmakers: borrowed.filter((b) => b.name !== name), borrowLocks: [...locks, until] } }
      );
      return res.json({ status: true, message: `Removed. This slot is free again on ${until.toDateString()}.`, data: await myAccess(authId) });
    }

    if (action !== 'add') return res.status(400).json({ status: false, message: 'Unknown action' });
    if (!access.monthly) return res.status(403).json({ status: false, message: 'Borrowing bookmakers comes with a monthly plan.' });
    const { bookmakers } = await getCatalog();
    const bookmaker = bookmakers.find((b) => b.status === 1 && b.name === name);
    if (!bookmaker) return res.status(404).json({ status: false, message: 'Bookmaker not found' });
    if (bookmaker.regions.some((r) => access.regions.includes(r))) return res.status(400).json({ status: false, message: `${name} is already in your regions` });
    if (borrowed.some((b) => b.name === name)) return res.status(400).json({ status: false, message: `${name} is already borrowed` });
    if (access.freeBorrowSlots <= 0) {
      const next = locks.length ? new Date(Math.min(...locks.map((d) => d.getTime()))) : null;
      return res.status(400).json({
        status: false,
        message: next ? `No free slot. The next one opens on ${next.toDateString()}.` : `You can borrow up to ${MAX_BORROWED} bookmakers.`,
      });
    }
    await UserSettingModel.updateOne({ authId }, { $set: { borrowedBookmakers: [...borrowed, { name, since: new Date() }], borrowLocks: locks } });
    res.json({ status: true, message: `${name} added`, data: await myAccess(authId) });
  } catch (error: any) {
    logger.error(`borrowBookmaker: ${error.message}`);
    res.status(500).json({ status: false, message: error.message });
  }
};

// ---- Accounts made before regions are in Nigeria. If they seem to be elsewhere, ask them once.
const countryOfLocation = (location: unknown) =>
  typeof location === 'string' ? location.split(',').pop()?.trim().toLowerCase() ?? '' : '';

export const regionStatus = async (req: AuthRequest, res: Response) => {
  try {
    const authId = req.auth?._id;
    const settings: any = await settingsOf(authId);
    const region = settings?.region ?? DEFAULT_REGION;
    let suggested: { code: string; name: string } | null = null;
    if (settings && !settings.regionPrompt) {
      const devices: any[] = Array.isArray(req.auth?.devices) ? req.auth.devices : [];
      const latest = [...devices].sort((a, b) => new Date(b?.lastLogin ?? 0).getTime() - new Date(a?.lastLogin ?? 0).getTime())[0];
      const country = countryOfLocation(latest?.location);
      const match = (await openRegions()).find((r) => r.name.toLowerCase() === country);
      if (match && match.code !== region) suggested = { code: match.code, name: match.name };
    }
    const names = Object.fromEntries((await getCatalog()).regions.map((r) => [r.code, r.name]));
    res.json({ status: true, data: { region, regionName: names[region] ?? region, asked: !!settings?.regionPrompt, suggested } });
  } catch (error: any) {
    logger.error(`regionStatus: ${error.message}`);
    res.status(500).json({ status: false, message: error.message });
  }
};

export const regionChoice = async (req: AuthRequest, res: Response) => {
  try {
    const authId = req.auth?._id;
    const { choice, region } = req.body ?? {};
    if (choice === 'keep') {
      await UserSettingModel.updateOne({ authId }, { $set: { regionPrompt: 'kept' } });
      return res.json({ status: true, message: 'Your region stays the same' });
    }
    const code = await isOpenRegion(region);
    if (choice !== 'switch' || !code) return res.status(400).json({ status: false, message: 'Choose a region' });
    await UserSettingModel.updateOne({ authId }, { $set: { region: code, regionPrompt: 'changed' } });
    res.json({ status: true, message: 'Region changed' });
  } catch (error: any) {
    logger.error(`regionChoice: ${error.message}`);
    res.status(500).json({ status: false, message: error.message });
  }
};

// ---- Personal Telegram alerts: the user opens t.me/<bot>?start=<code> and the bot links that chat to them
let botUsername: string | null = null;
const getBotUsername = async () => {
  if (botUsername) return botUsername;
  const me = await new TelegramBot(config.telegramBotToken).getMe();
  botUsername = me.username ?? null;
  return botUsername;
};

/** The secret part of the webhook address (so only Telegram, which got it from us, can call it). */
export const telegramWebhookSecret = () =>
  crypto.createHash('sha256').update(`oddsplug-telegram:${config.telegramBotToken}`).digest('hex').slice(0, 32);

export const telegramLink = async (req: AuthRequest, res: Response) => {
  try {
    const username = await getBotUsername();
    if (!username) return res.status(503).json({ status: false, message: 'Telegram is not available right now' });
    const token = crypto.randomBytes(12).toString('hex');
    await UserSettingModel.updateOne({ authId: req.auth?._id }, { $set: { telegramLink: { token, expiresAt: new Date(Date.now() + 30 * 60_000) } } });
    res.json({ status: true, data: { url: `https://t.me/${username}?start=${token}` } });
  } catch (error: any) {
    logger.error(`telegramLink: ${error?.message ?? error}`);
    res.status(500).json({ status: false, message: 'Could not prepare the Telegram link' });
  }
};

export const telegramDisconnect = async (req: AuthRequest, res: Response) => {
  try {
    await AuthenticationModel.updateOne({ _id: req.auth?._id }, { $set: { telegramChatId: '' } });
    res.json({ status: true, message: 'Telegram disconnected' });
  } catch (error: any) {
    res.status(500).json({ status: false, message: error.message });
  }
};

// Called by Telegram for every message to the bot (set up once from the admin settings page)
export const telegramWebhook = async (req: Request, res: Response) => {
  if (req.params.secret !== telegramWebhookSecret()) return res.sendStatus(404);
  res.sendStatus(200); // answer Telegram at once; replying to the user happens below
  try {
    const message = req.body?.message;
    const chatId = message?.chat?.id;
    const text: string = typeof message?.text === 'string' ? message.text.trim() : '';
    if (!chatId || !text || message.chat.type !== 'private') return;
    const bot = new TelegramBot(config.telegramBotToken);
    if (text.startsWith('/start')) {
      const token = text.split(/\s+/)[1] ?? '';
      const settings: any = token ? await UserSettingModel.findOne({ 'telegramLink.token': token }).lean() : null;
      if (!settings || new Date(settings.telegramLink?.expiresAt ?? 0).getTime() < Date.now()) {
        await bot.sendMessage(chatId, 'Open Oddsplug, go to your Dashboard and press "Connect Telegram" to link this chat to your account.');
        return;
      }
      // one account per chat: unlink it from anyone else first
      await AuthenticationModel.updateMany({ telegramChatId: String(chatId) }, { $set: { telegramChatId: '' } });
      await AuthenticationModel.updateOne({ _id: settings.authId }, { $set: { telegramChatId: String(chatId) } });
      await UserSettingModel.updateOne({ _id: settings._id }, { $set: { telegramLink: null } });
      await bot.sendMessage(chatId, '✅ Connected. You will get your Oddsplug arbitrage alerts here. Send /stop to turn them off.');
      return;
    }
    if (text === '/stop') {
      await AuthenticationModel.updateMany({ telegramChatId: String(chatId) }, { $set: { telegramChatId: '' } });
      await bot.sendMessage(chatId, 'Alerts turned off. Connect again from your Oddsplug dashboard any time.');
    }
  } catch (error: any) {
    logger.error(`telegramWebhook: ${error?.message ?? error}`);
  }
};
