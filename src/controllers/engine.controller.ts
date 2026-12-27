import { Request, Response } from 'express';
import { listServers, saveServer, serverOptions, ServerInputError } from '../services/system-server.service';
import MatchedMarketService from '../services/matched-market.service';
import { translateBookmakerMarket } from '../utils/helpers';
import logger from '../utils/logger';
import mongoose from "mongoose";
import config from '../utils/config';
import {
  TeamConnectError,
  connectTeams,
  removeTeam as removeSortedTeam,
  removeEvents as removeUnsortedEvents,
  findSimilarNames as findSimilarTeamNames,
  similarNameEvents as similarTeamNameEvents,
  connectNames as connectTeamNames,
  fetchMonths as fetchTeamMonths,
  fetchDays as fetchTeamDays,
  fetchDay as fetchTeamDay,
  fetchMatches as fetchTeamMatches,
  searchTeams as searchSortedTeams,
} from '../services/team-connect.service';

// Connect to MongoDB
export const connectToDB = async (collection, db="system") => {
  try{
    const dbSuffix = `oddsplug_${db}?authSource=admin`;
    const fullUri = config.mongoEngineURL + dbSuffix;
    const connection = await mongoose.createConnection(fullUri, {
      // useNewUrlParser: true,
      // useUnifiedTopology: true,
      serverSelectionTimeoutMS: 15000, // default, can be increased
      socketTimeoutMS: 20000,
    });
    // const connection = await  mongoose.createConnection(fullUri);
    let genericModel;
    if (collection === "scan_history") {
      genericModel = genericModel = connection.model(
        "ScanHistory",
        new mongoose.Schema({scanId:String,sport:String,status:String,eventType:String,scanType:String}, { collection: collection, strict: false })
      );
    }
    else if (collection === "revalidate_history") {
      genericModel = connection.model(
        "RevalidatorHistory",
        new mongoose.Schema({sport:String}, { collection: collection, strict: false })
      );
    }
    else if (collection === "server") {
      genericModel = connection.model(
        "Server",
        new mongoose.Schema({}, { collection: collection, strict: false })
      );
    }
    return {connection, genericModel};
  }
  catch (err) {
    throw new Error(`Error in connectToDB: ${err}`);
  }
};


// Fetch scan_history from selected DB
export const systemScanHistories = async (req: Request, res: Response) => {
  try {
    const {connection, genericModel:ScanHistory } = await connectToDB("scan_history", "system");
    const {filter,limit,page} = req.body;
    const skip = (page - 1) * limit;
    let records;
    if(filter){
      records = await ScanHistory.find(filter).sort({ startedAt: -1 }).skip(skip).limit(limit).exec();
    }
    else{
      records = await ScanHistory.find().sort({ startedAt: -1 }).skip(skip).limit(limit).exec();
    }
    res.json({ status: true, data: records });

    await connection.close();
    // mongoose.disconnect();
  } catch (err) {
    logger.error("Error in systemScanHistories:", err);
    res.status(500).json({status:false,message:`Error Fetching Scan Histories: ${err}`});
  }
};

// Fetch scan_history by scanId

export const systemScanHistory = async (req: Request, res: Response) => {
  try {
    const {connection, genericModel:ScanHistory } = await connectToDB("scan_history", "system");
    const scanId = req.params.scanId
    const record = await ScanHistory.find({scanId}).exec();
    res.json({ status: true, data: record });
    await connection.close();
  } catch (err) {
    logger.error("Error in systemScanHistory:", err);
    res.status(500).json({status:false,message:`Error Fetching Scan History: ${err}`});
  }
};



// Fetch revalidate_history from selected DB
export const systemRevalidateHistories = async (req: Request, res: Response) => {
  try {
    const {connection, genericModel:RevalidateHistory } = await connectToDB("revalidate_history", "system");
    const {filter,limit,page} = req.body;

    const skip = (page - 1) * limit;
    let records;
    if(filter){
      records = await RevalidateHistory.find(filter).sort({ date: -1 }).skip(skip).limit(limit).exec();
    }
    else{
      records = await RevalidateHistory.find().sort({ date: -1 }).skip(skip).limit(limit).exec();
    }
    res.json({ status: true, data: records });

    await connection.close();
  } catch (err) {
    logger.error("Error in systemRevalidateHistories:", err);
    res.status(500).json({status:false,message:`Error Fetching Revalidate Histories: ${err}`});
  }
};

// Fetch revalidate_history by scanId
export const systemRevalidateHistory = async (req: Request, res: Response) => {
  try {
    const {connection, genericModel:RevalidateHistory } = await connectToDB("revalidate_history", "system");
    const scanId = req.params.scanId
    const record = await RevalidateHistory.find({scan_id:scanId}).exec();
    res.json({ status: true, data: record });
    await connection.close();
  } catch (err) {
    logger.error("Error in systemRevalidateHistory:", err);
    res.status(500).json({status:false,message:`Error Fetching matched Revalidate History: ${err}`});
  }
};



export const systemServers = async (req: Request, res: Response)=>{
  try{
    res.json({ status: true, data: await listServers() });
  }
  catch(err){
    logger.error(`Error in systemServers: ${err}`)
    res.status(500).send({status:false,message:`Error Fetching system servers: ${err}`})
  }
}

// ---------------------------------------------------------------------------
// Connect Teams: engine > oddsplug_s_<sport> db (teams_unsorted / teams_sorted)
// ---------------------------------------------------------------------------
const sendTeamConnectError = (res: Response, where: string, err: any) => {
  if (err instanceof TeamConnectError) {
    return res.status(err.statusCode).json({ status: false, message: err.message });
  }
  logger.error(`Error in ${where}: ${err}`);
  return res.status(500).json({ status: false, message: `Error in ${where}: ${err?.message ?? err}` });
};

export const connectTeamsMonths = async (req: Request, res: Response) => {
  try {
    const data = await fetchTeamMonths(req.params.sport);
    res.json({ status: true, data });
  } catch (err) {
    sendTeamConnectError(res, 'connectTeamsMonths', err);
  }
};

export const connectTeamsDays = async (req: Request, res: Response) => {
  try {
    const data = await fetchTeamDays(req.params.sport, String(req.query.month ?? ''));
    res.json({ status: true, data });
  } catch (err) {
    sendTeamConnectError(res, 'connectTeamsDays', err);
  }
};

const isoDate = (value: unknown) => (/^\d{4}-\d{2}-\d{2}$/.test(String(value)) ? String(value) : null);

export const connectTeamsDay = async (req: Request, res: Response) => {
  try {
    const date = isoDate(req.query.date);
    if (!date) return res.status(400).json({ status: false, message: 'A valid date (YYYY-MM-DD) is required' });
    const data = await fetchTeamDay(req.params.sport, date);
    res.json({ status: true, data });
  } catch (err) {
    sendTeamConnectError(res, 'connectTeamsDay', err);
  }
};

export const connectTeamsMatches = async (req: Request, res: Response) => {
  try {
    const date = isoDate(req.query.date);
    const hour = String(req.query.hour ?? '');
    if (!date || !/^\d{2}$/.test(hour)) {
      return res.status(400).json({ status: false, message: 'A valid date (YYYY-MM-DD) and hour (00-23) are required' });
    }
    let cursor: { time: string; home: string; away: string } | null = null;
    if (req.query.cursor) {
      try {
        const parsed = JSON.parse(String(req.query.cursor));
        if (typeof parsed?.time === 'string' && typeof parsed?.home === 'string' && typeof parsed?.away === 'string') {
          cursor = { time: parsed.time, home: parsed.home, away: parsed.away };
        }
      } catch {
        return res.status(400).json({ status: false, message: 'Invalid cursor' });
      }
    }
    const data = await fetchTeamMatches(req.params.sport, date, hour, req.query.view, cursor);
    res.json({ status: true, data });
  } catch (err) {
    sendTeamConnectError(res, 'connectTeamsMatches', err);
  }
};

export const connectTeamsSearch = async (req: Request, res: Response) => {
  try {
    const data = await searchSortedTeams(req.params.sport, String(req.query.q ?? ''));
    res.json({ status: true, data });
  } catch (err) {
    sendTeamConnectError(res, 'connectTeamsSearch', err);
  }
};

export const connectTeamsLink = async (req: Request, res: Response) => {
  try {
    const { teamId, selections } = req.body ?? {};
    const auth: any = (req as any).auth;
    const data = await connectTeams(
      req.params.sport,
      { teamId, selections: Array.isArray(selections) ? selections : [] },
      {
        username: auth?.username ?? auth?.email ?? String(auth?._id ?? ''),
        ip: String(req.headers['x-forwarded-for'] ?? req.socket.remoteAddress ?? '').split(',')[0].trim(),
        device: String(req.headers['user-agent'] ?? ''),
      }
    );
    res.json({ status: true, message: 'Teams connected', data });
  } catch (err) {
    sendTeamConnectError(res, 'connectTeamsLink', err);
  }
};

export const connectTeamsDeleteTeam = async (req: Request, res: Response) => {
  try {
    const auth: any = (req as any).auth;
    // Destructive: the `bot` role (used by automation) may not do this
    if (!['admin', 'super_admin', 'root'].includes(auth?.role)) {
      return res.status(403).json({ status: false, message: 'You are not allowed to delete teams' });
    }
    const data = await removeSortedTeam(req.params.sport, req.params.teamId, {
      username: auth?.username ?? auth?.email ?? String(auth?._id ?? ''),
      ip: String(req.headers['x-forwarded-for'] ?? req.socket.remoteAddress ?? '').split(',')[0].trim(),
      device: String(req.headers['user-agent'] ?? ''),
    });
    logger.info(`Team removed (${req.params.sport}): ${data.id} "${data.name}" by ${auth?.username}, ${data.unlinkedEvents} events unlinked`);
    res.json({
      status: true,
      message: `Deleted "${data.name}"${data.unlinkedEvents ? ` and unlinked ${data.unlinkedEvents} events` : ''}`,
      data,
    });
  } catch (err) {
    sendTeamConnectError(res, 'connectTeamsDeleteTeam', err);
  }
};

export const connectTeamsDeleteEvents = async (req: Request, res: Response) => {
  try {
    const auth: any = (req as any).auth;
    // Destructive: the `bot` role (used by automation) may not do this
    if (!['admin', 'super_admin', 'root'].includes(auth?.role)) {
      return res.status(403).json({ status: false, message: 'You are not allowed to delete teams' });
    }
    const matchIds = Array.isArray(req.body?.matchIds) ? req.body.matchIds.map(String) : [];
    const data = await removeUnsortedEvents(req.params.sport, matchIds, {
      username: auth?.username ?? auth?.email ?? String(auth?._id ?? ''),
      ip: String(req.headers['x-forwarded-for'] ?? req.socket.remoteAddress ?? '').split(',')[0].trim(),
      device: String(req.headers['user-agent'] ?? ''),
    });
    logger.info(`Unsorted events removed (${req.params.sport}): ${data.removed} by ${auth?.username}`);
    res.json({ status: true, message: `Deleted ${data.removed} events`, data });
  } catch (err) {
    sendTeamConnectError(res, 'connectTeamsDeleteEvents', err);
  }
};

export const connectTeamsSimilarNames = async (req: Request, res: Response) => {
  try {
    const data = await findSimilarTeamNames(req.params.sport, String(req.query.query ?? ''), String(req.query.mode ?? 'exact'));
    res.json({ status: true, data });
  } catch (err) {
    sendTeamConnectError(res, 'connectTeamsSimilarNames', err);
  }
};

export const connectTeamsSimilarNameEvents = async (req: Request, res: Response) => {
  try {
    const data = await similarTeamNameEvents(req.params.sport, String(req.query.name ?? ''));
    res.json({ status: true, data });
  } catch (err) {
    sendTeamConnectError(res, 'connectTeamsSimilarNameEvents', err);
  }
};

export const connectTeamsLinkNames = async (req: Request, res: Response) => {
  try {
    const { teamId, names, mainName } = req.body ?? {};
    const auth: any = (req as any).auth;
    const data = await connectTeamNames(
      req.params.sport,
      {
        teamId: typeof teamId === 'string' ? teamId : null,
        names: Array.isArray(names) ? names.map(String) : [],
        mainName: typeof mainName === 'string' ? mainName : null,
      },
      {
        username: auth?.username ?? auth?.email ?? String(auth?._id ?? ''),
        ip: String(req.headers['x-forwarded-for'] ?? req.socket.remoteAddress ?? '').split(',')[0].trim(),
        device: String(req.headers['user-agent'] ?? ''),
      }
    );
    res.json({ status: true, message: `Linked ${data.modified} events to "${data.name}"`, data });
  } catch (err) {
    sendTeamConnectError(res, 'connectTeamsLinkNames', err);
  }
};


// ---- Add and change scanner servers (super admin and root). They are switched off, never deleted, from here.
const canChangeServers = (req: Request) => ['super_admin', 'root'].includes((req as any).auth?.role);

export const systemServerOptions = async (_req: Request, res: Response) => {
  try { res.json({ status: true, data: await serverOptions() }); }
  catch (err: any) {
    logger.error(`Error in systemServerOptions: ${err}`);
    res.status(500).send({ status: false, message: `Error reading server options: ${err?.message ?? err}` });
  }
};

export const saveSystemServer = async (req: Request, res: Response) => {
  if (!canChangeServers(req)) return res.status(403).json({ status: false, message: 'Only super admins and root can add or change servers' });
  try {
    const { server, warnings } = await saveServer({ ...req.body, _id: req.params.id ?? req.body?._id });
    res.json({ status: true, message: req.params.id ? 'Server saved' : 'Server added', data: server, warnings });
  } catch (err: any) {
    if (err instanceof ServerInputError) return res.status(400).json({ status: false, message: err.message });
    logger.error(`Error in saveSystemServer: ${err}`);
    res.status(500).send({ status: false, message: `Error saving the server: ${err?.message ?? err}` });
  }
};
