import { Request, Response } from 'express';
import logger from '../utils/logger';
import { activeSports, getSports, marketNameCounts, saveSport, SportError, SPORT_ICONS } from '../services/sport.service';

const shown = (s: any) => ({ name: s.name, idName: s.idName, icon: s.icon, order: s.order, status: s.status });

// Public: the sports that are on for everyone, in order (header tabs, settings)
export const listSports = async (_req: Request, res: Response) => {
  try {
    res.json({ status: true, data: (await activeSports()).map(shown) });
  } catch (error: any) {
    logger.error(`listSports: ${error?.message ?? error}`);
    res.status(500).json({ status: false, message: 'Could not read the sports' });
  }
};

// Admin: every sport, on and off, with how many market names utilities has for it (counted now)
export const listSportsAdmin = async (_req: Request, res: Response) => {
  try {
    const { sports, saved } = await getSports(true);
    const names = await marketNameCounts(sports.map((s) => s.idName));
    res.json({
      status: true,
      data: {
        saved, // false: the defaults from the code, all written to the database on the first change
        icons: SPORT_ICONS,
        sports: sports.map((s) => ({ ...shown(s), _id: s._id, marketNames: names[s.idName] ?? 0 })),
      },
    });
  } catch (error: any) {
    logger.error(`listSportsAdmin: ${error?.message ?? error}`);
    res.status(500).json({ status: false, message: 'Could not read the sports' });
  }
};

// Admin: add or change a sport (super admin and root)
export const postSport = async (req: Request, res: Response) => {
  if (!['super_admin', 'root'].includes((req as any).auth?.role)) {
    return res.status(403).json({ status: false, message: 'Only a super admin or root can change sports' });
  }
  try {
    const sport = await saveSport(req.body);
    res.json({ status: true, message: `${sport.name} saved`, data: sport });
  } catch (error: any) {
    if (error instanceof SportError) return res.status(400).json({ status: false, message: error.message });
    logger.error(`postSport: ${error?.message ?? error}`);
    res.status(500).json({ status: false, message: `Saving the sport failed: ${error?.message ?? error}` });
  }
};
