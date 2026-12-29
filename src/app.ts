import compression from 'compression';
import express from 'express';
import cors from 'cors';
import path from 'path';
import bodyParser from 'body-parser';
import cookieParser from 'cookie-parser';
import requestIp from 'request-ip';
import busboyBodyParser  from 'busboy-body-parser';
// import cron from 'node-cron';
import moment from 'moment';
import db from './infrastructure/index';
import userRoutes from './routes/user.route';
import { telegramWebhook } from './controllers/region.controller';
import adminRoutes from './routes/admin.route';
import betRoutes from './routes/bet.route';
import authRoutes from './routes/auth.route';
import botRoutes from './routes/bot.route';
import logRoutes from './routes/log.route';
import emailRoutes from './routes/email.route';

// import { Server as SocketIOServer} from 'socket.io';
import { initSocket } from './utils/socket';
import { startStaleArbitrageJob } from './services/arbitrage-expiry.service';
import { startStaleMiddleJob } from './services/middle.service';
import { startPaymentCheckJob } from './services/payment.service';
import { paystackWebhook } from './controllers/payment.controller';
import { paystackReady } from './services/paystack.service';
import { startEmailListeners } from './consumers/progress.consumer';
import http from 'http';
import 'dotenv/config';
import ArbitrageService from './services/arbitrage.service';
import logger from './utils/logger';

(async () => {
    await db.connect(); 
})();
// db.connect()
const port = process.env.PORT || 3400
const app = express()
const server = http.createServer(app);
// Gzip the responses (only to browsers that ask, and only above 1 kB): the arbitrage list is about 1 MB of
// JSON and about 10 times smaller compressed. Requests and the socket connection are not affected.
app.use(compression({ threshold: 1024 }));
const CORS_ORIGIN = "*";
// A batch of arbitrages is larger than the default 100kb limit. Must come before the general parsers.
app.use('/v1/bot/post-arbitrages', bodyParser.urlencoded({extended:true, limit:'5mb'}), bodyParser.json({limit:'5mb'}));
app.use('/v1/bot/post-middles', bodyParser.urlencoded({extended:true, limit:'5mb'}), bodyParser.json({limit:'5mb'}));
// Paystack signs the exact bytes it sends: read them raw, before any JSON parser touches the body
app.post('/v1/payments/paystack/webhook', express.raw({ type: '*/*', limit: '100kb' }), paystackWebhook);
app.use(express.json());
// Middleware to get client's IP address
app.use(requestIp.mw());
// app.use(cors()); 
// app.use(cors({
//     credentials: true,
//     origin: ['http://localhost:3400','http://localhost:3000','https://oddsplug.com','https://admin.oddsplug.com'] // or an array of allowed origins
// }));

const oddsplugDomain = /\.?oddsplug\.com$/;  // matches oddsplug.com and all subdomains

app.use(cors({
  origin: function (origin, callback) {
    // allow requests with no origin (mobile apps, server-to-server, curl)
    if (!origin) return callback(null, true);

    let hostname;
    try {
      hostname = new URL(origin).hostname;
    } catch (err) {
      return callback(new Error('Invalid Origin'), false);
    }

    // allow oddsplug.com + any subdomain, and localhost (any port)
    if (oddsplugDomain.test(hostname) || hostname === 'localhost') {
      return callback(null, true);
    }

    // otherwise block
    const msg = 'The CORS policy for this site does not allow access from the specified Origin.';
    return callback(new Error(msg), false);
  },
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization']
}));

// Preflight handler
app.options('*', cors());

// Use busboy-body-parser to handle multipart/form-data requests
// app.use(busboyBodyParser({ limit: '50mb' }));
// app.use(busboyBodyParser());
app.use(busboyBodyParser({ multi: true }));
// parser requests of content-type - application/json
app.use(bodyParser.json())
// parse requests of content-type - application/x-www-form-urlencoded
app.use(bodyParser.urlencoded({extended:true}));
app.use(cookieParser());

// ─── Socket.IO Initialization ──────────────────────────
const io = initSocket(server, CORS_ORIGIN);

// Socket Initialization
// const io = new SocketIOServer(server, {
//   cors: {
//     origin:CORS_ORIGIN,
//   },
// });

app.use((req,res,next)=>{
  app.locals.url = req.url;
  // Store the io object in res.locals
  res.locals.socket_io = io
  next();
})


// Global engine-level protection (Socket.IO v4+)
io.engine.on('connection_error', (err) => {
  // ECONNRESET is extremely common & harmless in dev
  if (err.code === 'ECONNRESET' || err.code === 'EPIPE') {
    return;
  }
  // Only the code and message (e.g. 1 "Session ID unknown"): never err.req, which holds cookies, tokens and the URL
  const message = typeof err?.message === 'string' ? err.message.slice(0, 200) : 'unknown';
  logger.error(`Engine connection_error: code ${err?.code ?? 'none'}, ${message}`)
});
if (process.env.NODE_ENV !== 'production') {
  process.on('uncaughtException', (err: any) => {
    if (err?.code === 'ECONNRESET' || err?.code === 'EPIPE') {
    // swallow – extremely common with websockets in dev
      return;
    }
    logger.error(`Uncaught Exception (dev mode):${err}`)
    process.exit(1);
  });
}


// Update Arbitrage Status for arbitrage that has their last updated status 10 minutes ago
function updateArbitrageStatus(){
    try{
        const lagosTimestamp = moment.tz('Africa/Lagos').format();
        const timeLimit = moment(lagosTimestamp).subtract(10,"minutes").unix()
        const filter = {
            status: 1,
            lastUpdateAt: { $lt: timeLimit }
        };    
        // Define the update operation
        const update = {
            $set: { status: 0} 
        };
        const arbitrageService = new ArbitrageService();
        arbitrageService.updateArbitrage(filter,update)
    }
    catch(error){
        logger.error(`Error in bot removing arbitrage: ${error}`)
    }
}

// updateArbitrageStatus()
// Cron job running every 5 minutes
// cron.schedule('*/5 * * * *', () => {
//     // console.log('running a task every 5 minutes');
//     updateArbitrageStatus()
// })

// Telegram calls this for every message to the bot ("Connect Telegram"); the secret in the address keeps others out
app.post('/v1/telegram/webhook/:secret', telegramWebhook);
app.use('/v1/users/', userRoutes);
app.use('/v1/admin/', adminRoutes);
app.use('/v1/bet/', betRoutes);
app.use('/v1/auth/', authRoutes);
app.use('/v1/bot/', botRoutes);
app.use('/v1/logs/', logRoutes);
app.use('/v1/email/', emailRoutes);

// Serve static files from the /assets directory
// This allows the client to access the files in the /assets directory eg http://localhost:4001/assets/countries.json
// app.use('/assets', express.static(path.join(__dirname, 'assets')));
app.use('/assets', express.static(path.join(__dirname, '../assets')));
// const ASSETS_PATH =
//   process.env.NODE_ENV === 'production'
//     ? path.join(__dirname, 'assets')
//     : path.join(__dirname, '../assets');

// app.use('/assets', express.static(ASSETS_PATH));


// io.on('connection', (socket) => {
//   console.log(`[socket] new connection → ${socket.id}`);
// });

// Basic route for monitoring the server status, uptime, and health
app.get('/', (req, res) => {
  res.send('Welcome to Oddsplug API Server 🏆📊⚽');
});

// 404 Error Handler
app.use((req, res, next) => {
  res.status(404).json({status:"error", message:"Not found"});
});

// app.listen(port, (err) => {
//     if(err){
//         console.log(`Error: ${err.message}`);
//     }
//     else{
//         console.log(`listening to port ${port}`);
//     }
// })


// app.listen(port, () => {
server.listen(port,()=>{
  console.log(`listening to port ${port}`);
  // Expire arbitrages no scan has touched for a while (ARB_STALE_PREMATCH_MINUTES / ARB_STALE_LIVE_MINUTES)
  startStaleArbitrageJob(io);
  startStaleMiddleJob(io); // the same limits, for middles
  paystackReady(); // logs once if PAYSTACK_SECRET_KEY is missing
  startPaymentCheckJob();
})



// ─── Start listening for RabbitMQ progress messages ──────────
// This should run AFTER the server (and socket) is listening
// Each listener reconnects on its own if RabbitMQ is down or the connection drops
startEmailListeners();
export default app;