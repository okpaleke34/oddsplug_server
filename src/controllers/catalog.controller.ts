import { Request, Response } from 'express';
import TelegramBot from 'node-telegram-bot-api';
import logger from '../utils/logger';
import config from '../utils/config';
import SubscriptionService from '../services/subscription.service';
import { getCatalog, saveBookmaker, saveRegion, saveRegionPrices, priceFor, CatalogError } from '../services/catalog.service';
import { telegramWebhookSecret } from './region.controller';
import { iconFile, IconError, saveIcon } from '../services/bookmaker-icon.service';

// Admin: bookmakers, regions and region prices. Reading is for any administrator, changing for super admin and root.
const canChange = (req: Request) => ['super_admin', 'root'].includes((req as any).auth?.role);

const fail = (res: Response, error: any, what: string) => {
  if (error instanceof CatalogError) return res.status(400).json({ status: false, message: error.message });
  logger.error(`${what}: ${error?.message ?? error}`);
  res.status(500).json({ status: false, message: `${what} failed: ${error?.message ?? error}` });
};

export const getCatalogAdmin = async (_req: Request, res: Response) => {
  try {
    const { bookmakers, regions, saved } = await getCatalog(true);
    const plans: any[] = await new SubscriptionService().getAllActivePlans();
    res.json({
      status: true,
      data: {
        saved, // false: these are the defaults from the code, written to the database on the first change
        regions: regions.map((r) => ({
          ...r,
          bookmakers: bookmakers.filter((b) => b.regions.includes(r.code)).length,
          prices: plans.map((p) => ({ planId: String(p._id), plan: p.name, durationInDays: p.durationInDays, price: priceFor(p, r) })),
        })),
        bookmakers,
      },
    });
  } catch (error) { fail(res, error, 'Reading bookmakers and regions'); }
};

export const postBookmaker = async (req: Request, res: Response) => {
  if (!canChange(req)) return res.status(403).json({ status: false, message: 'Only super admins and root can change bookmakers' });
  try { res.json({ status: true, message: 'Bookmaker saved', data: await saveBookmaker(req.body) }); }
  catch (error) { fail(res, error, 'Saving the bookmaker'); }
};

// Admin: upload a bookmaker icon (the browser has already made it a 32x32 PNG). Uploading and saving the
// bookmaker are two steps: this only answers the address to put in the form.
export const postBookmakerIcon = async (req: Request, res: Response) => {
  if (!canChange(req)) return res.status(403).json({ status: false, message: 'Only super admins and root can change bookmakers' });
  try {
    const saved = await saveIcon(req.body?.png, String((req as any).auth?._id ?? ''));
    res.json({ status: true, message: 'Picture uploaded', data: saved });
  } catch (error: any) {
    if (error instanceof IconError) return res.status(400).json({ status: false, message: error.message });
    fail(res, error, 'Uploading the picture');
  }
};

// Public: an uploaded icon. Its address holds the hash of the file, so it never changes: cached for a year.
export const getBookmakerIcon = async (req: Request, res: Response) => {
  const notFound = () => res.status(404).set({ 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }).type('text/plain').send('Not found');
  try {
    const bytes = await iconFile(req.params.file);
    if (!bytes) return notFound();
    res.status(200).set({
      'Content-Type': 'image/png',
      'Content-Length': String(bytes.length),
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'public, max-age=31536000, immutable',
      'Cross-Origin-Resource-Policy': 'cross-origin', // shown on oddsplug.com from api.oddsplug.com
      'Content-Security-Policy': "default-src 'none'",
    }).end(bytes);
  } catch (error: any) {
    logger.error(`getBookmakerIcon: ${error?.message ?? error}`);
    res.status(500).set({ 'Cache-Control': 'no-store' }).type('text/plain').send('Could not read the picture');
  }
};

export const postRegion = async (req: Request, res: Response) => {
  if (!canChange(req)) return res.status(403).json({ status: false, message: 'Only super admins and root can change regions' });
  try { res.json({ status: true, message: 'Region saved', data: await saveRegion(req.body) }); }
  catch (error) { fail(res, error, 'Saving the region'); }
};

export const postRegionPrices = async (req: Request, res: Response) => {
  if (!canChange(req)) return res.status(403).json({ status: false, message: 'Only super admins and root can change prices' });
  try { await saveRegionPrices(req.body?.region, req.body?.prices); res.json({ status: true, message: 'Prices saved' }); }
  catch (error) { fail(res, error, 'Saving the prices'); }
};

// Telegram sends messages to the bot (for "Connect Telegram") to this server once the webhook is set
const webhookURL = () => `${config.apiPublicURL}/v1/telegram/webhook/${telegramWebhookSecret()}`;

export const getTelegramWebhook = async (req: Request, res: Response) => {
  if (!canChange(req)) return res.status(403).json({ status: false, message: 'Settings are for super admins and root' });
  try {
    const info: any = await new TelegramBot(config.telegramBotToken).getWebHookInfo();
    res.json({ status: true, data: { connected: info?.url === webhookURL(), url: info?.url ? info.url.replace(/[a-f0-9]{32}$/, '…') : '', expected: config.apiPublicURL, pending: info?.pending_update_count ?? 0, lastError: info?.last_error_message ?? null } });
  } catch (error) { fail(res, error, 'Reading the Telegram webhook'); }
};

export const postTelegramWebhook = async (req: Request, res: Response) => {
  if ((req as any).auth?.role !== 'root') return res.status(403).json({ status: false, message: 'Only root can connect the Telegram bot' });
  try {
    await new TelegramBot(config.telegramBotToken).setWebHook(webhookURL(), { allowed_updates: ['message'] } as any);
    res.json({ status: true, message: 'Telegram bot connected to this server' });
  } catch (error) { fail(res, error, 'Connecting the Telegram bot'); }
};
