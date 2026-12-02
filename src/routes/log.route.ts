import mongoose, { ObjectId } from 'mongoose';
import { Router, Request, Response } from 'express';
import logger, { moduleLogger } from '../utils/logger';
import ActivityService from '../services/activity.service';
import { env } from 'process';


const router = Router();
const webLogger = moduleLogger("web");

// --- Loki Config ---
const LOKI_URL = process.env.LOKI_URL || "https://oes1.oddsplug.com/loki/api/v1/push";
const APP_NAME = "oddsplug-web"; // change to your app name

// --- Log Interface ---
interface BrowserLog {
    level: string;
    message: string;
    meta?: Record<string, any>;
    url?: string;
    sessionId?: string;
    userId?: string | null;
    userAgent?: string;
    timestamp?: string;
}
// --- Route ---
router.post("/", async (req: Request, res: Response): Promise<Response> => {
    const logs: BrowserLog[] = req.body;
    if (!Array.isArray(logs) || logs.length === 0) {
        return res.status(400).json({ status: false, message: "No logs received" });
    }

    // Just log it to save them to the file
    logs.forEach(log => {
        webLogger.log(log.level, log.message, { meta: log.meta, url: log.url, sessionId: log.sessionId, userId: log.userId, userAgent: log.userAgent, timestamp: log.timestamp });
    });
    return res.json({ status: true });

    // // Get the environment, defaulting to 'development' if not set
    // const currentEnv = process.env.NODE_ENV || 'development';
    // // logger.error({ LOKI_URL, currentEnv, logs });
    // if (currentEnv === 'development') {
    //     // In development, just log to console
    //     logs.forEach(log => {
    //         logger.log(log.level, "WEB_LOG: "+log.message, { meta: log.meta, url: log.url, sessionId: log.sessionId, userId: log.userId, userAgent: log.userAgent, timestamp: log.timestamp });
    //     });
    //     return res.json({ status: true });
    // }

    // // Prepare Loki payload
    // const streams = [
    //     {
    //         stream: { app: APP_NAME, source: "browser" },
    //         values: logs.map((log) => [
    //             `${Date.now()}000000`, // timestamp in nanoseconds
    //             JSON.stringify({
    //                 level: log.level,
    //                 message: log.message,
    //                 meta: log.meta,
    //                 url: log.url,
    //                 sessionId: log.sessionId,
    //                 userId: log.userId || null,
    //                 userAgent: log.userAgent,
    //                 timestamp: log.timestamp || new Date().toISOString(),
    //             }),
    //         ]),
    //     },
    // ];

    // try {
    //     const response = await fetch(LOKI_URL, {
    //         method: "POST",
    //         headers: { "Content-Type": "application/json" },
    //         body: JSON.stringify({ streams }),
    //     });

    //     if (!response.ok) {
    //         const errorText = await response.text();
    //         logger.error("Loki error:", errorText);
    //         return res.status(500).json({ status: false, message: "Failed to push logs" });
    //     }

    //     return res.json({ status: true });
    // } catch (err: any) {
    //     logger.error("Fetch error:", err);
    //     return res.status(500).json({ status: false, message: "Failed to send logs", error: err.message });
    // }
});


router.get("/check", async (req: Request, res: Response): Promise<Response> => {
    const url = "https://oes1.oddsplug.com/truck-tracker/api/cities/687f8d56a2cfacc48e9777ea";
    // visit this web
    try {
        const response = await fetch(url);
        if (!response.ok) {
            logger.error("Health check failed:", {url, status: response.status});
            return res.status(500).json({ status: false, message: "Health check failed" });
        }
        const data = await response.json();
        logger.info("Health check success:", {url, data});
        return res.json({ status: true, message: "Health check success", data });
    } catch (err: any) {
        logger.error("Health check error:", {url, error: err.message});
        return res.status(500).json({ status: false, message: "Health check error", error: err.message });
    }
});


router.get("/health", async (req: Request, res: Response): Promise<Response> => {

    try {
        return res.json({ status: true, message: "Health check success"});
    } catch (err: any) {
        return res.status(500).json({ status: false, message: "Health check error", error: err.message });
    }
});

router.get("/write-log", async (req: Request, res: Response): Promise<Response> => {

    try {
        logger.info("Test log from /write-log endpoint");
        logger.error("Test error log from /write-log endpoint");
        return res.json({ status: true, message: "Log write success"});
    } catch (err: any) {
        return res.status(500).json({ status: false, message: "log write error", error: err.message });
    }
});


router.post("/activity", async (req: Request, res: Response): Promise<Response> => {
   try {
    const events = req.body;
    const activityService = new ActivityService();

    // 1. Basic validation
    if (!Array.isArray(events) || events.length === 0) {
      return res.status(400).json({
        status: false,
        message: 'Invalid payload: expected non-empty array of activity events',
      });
    }

    // 2. Enrich events with server-side data
    const enrichedEvents = events.map((event: any) => {
      // Handle x-forwarded-for (may be comma-separated list or array)
      const forwarded = req.headers['x-forwarded-for'];
      const clientIp =
        typeof forwarded === 'string'
          ? forwarded.split(',')[0].trim()
          : Array.isArray(forwarded)
            ? forwarded[0]
            : req.ip || null;
        // Convert userId to ObjectId if present
        if (event.userId != null && event.userId != undefined && event.userId != "" && event.userId != "anonymous") {
          const userId = new mongoose.Types.ObjectId(event.userId as string);
          event.userId = userId;
          // console.log("Handled userId:", event.userId);
        }
        else{
          // console.log("Cant handle userId:", event.userId);
        }
      return {
        ...event,
        ipAddress: clientIp,
        userAgent: req.headers['user-agent'] || null,
        // Optional future enrichment:
        // country: geoip?.lookup(clientIp)?.country || null,
      };
    });

    // console.log("Enriched Events:", enrichedEvents);
    // 3. Save via service (supports both single object and array)
    const saved = await activityService.createActivity(enrichedEvents);

    const count = Array.isArray(saved) ? saved.length : 1;

    return res.status(200).json({
      status: true,
      message: `Activity (${count}) recorded successfully`,
      count,
    });
  } catch (error: any) {
    // Log the error with context
    logger.error('Failed to process activity events', {
      error: error.message,
      stack: error.stack,
      bodyLength: Array.isArray(req.body) ? req.body.length : 'invalid',
      // Optional: include first event for debugging (be careful with PII)
      // sampleEvent: req.body?.[0] || null,
    });

    return res.status(500).json({
      status: false,
      message: 'Failed to save activity',
      ...(process.env.NODE_ENV === 'development' && { error: error.message }),
    });
  }
});
export default router;