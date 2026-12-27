import { Request, Response, NextFunction } from 'express';
import crypto from 'crypto';
import jwt from 'jsonwebtoken';
// import dotenv from 'dotenv';
// import Auth from '../models/authModel';

// dotenv.config();
import AuthService from '../services/authentication.service';
import logger from '../utils/logger';
import config from '../utils/config';

export const protect = async (req: Request, res: Response, next: NextFunction) => {
//   let token;

//   if (req.headers.authorization && req.headers.authorization.startsWith('Bearer')) {
//     try {
//       token = req.headers.authorization.split(' ')[1];
//       const decoded: any = jwt.verify(token, config.jwt);

//       req.user = await Auth.findById(decoded.id).select('-password');
//       next();
//     } catch (error) {
//       res.status(401).json({ message: 'Not authorized, token failed' });
//     }
//   }

//   if (!token) {
//     res.status(401).json({ message: 'Not authorized, no token' });
//   }
};


// Bots (the scanner) prove who they are with a cookie named `robot` that holds BOT_COOKIE_SECRET from .env.
// With no secret set, every bot request is refused (it never lets everyone in).
let warnedNoBotSecret = false;
const sameSecret = (given: unknown, expected: string) => {
    if(typeof given !== "string") return false;
    const a = Buffer.from(given);
    const b = Buffer.from(expected);
    return a.length === b.length && crypto.timingSafeEqual(a, b); // constant time, so the secret cannot be guessed from response times
}

export const botAuth = (req: Request, res: Response, next: NextFunction) =>{
    if(!config.botCookieSecret){
        if(!warnedNoBotSecret){
            warnedNoBotSecret = true
            logger.error("BOT_COOKIE_SECRET is not set: all bot requests are refused")
        }
        return res.status(404).json({message:"Not authenticated"});
    }
    if(sameSecret(req.cookies?.robot, config.botCookieSecret)){
        res.locals.bot = true
        return next()
    }
    res.status(404).json({message:"Not authenticated"});
}

export const authenticateUserToken = async (req, res, next) => {
    const authHeader = req.headers.authorization;
    const token = authHeader && authHeader.split(' ')[1];
    if (token == null) return res.sendStatus(401);
    
    jwt.verify(token, config.accessToken, async (err, user) => {
      if (err){
        // console.log({err})
        if(err.name == "TokenExpiredError")
          return res.status(403).json({status:false,message:"Token Expired, Log in again"});
        else
          return res.status(403).json({status:false,message:err.message});
      }
      const { email, id } = user.user
        try {
            const authService = new AuthService();
            const auths = await authService.getAuthentication({ _id:id });
            if(!auths || auths.length == 0){
              return res.status(400).json({status:false, message: "User does not exist" });
            }
            // sessions ended (e.g. Google took over an account whose email was never verified)
            const endedAt: any = (auths[0] as any).sessionsEndedAt
            if(endedAt instanceof Date && (typeof user?.iat !== "number" || user.iat < Math.floor(endedAt.getTime() / 1000))){
              return res.status(403).json({status:false, message: "Session ended, log in again" });
            }
            req.auth = auths[0];
            next();
        }  
        catch (error:any) {
            logger.error(`Error logging out: ${error}`)
            res.json({status:false, message: error.message });
        }
    });
};



export const authenticateAdminToken = async (req, res, next) => {
    const authHeader = req.headers.authorization;
    const token = authHeader && authHeader.split(' ')[1];
    if (token == null) return res.sendStatus(401);
    
    jwt.verify(token, config.accessToken, async (err, user) => {
      if (err){
        // console.log({err})
        if(err.name == "TokenExpiredError")
            return res.status(403).json({status:false,message:"Token Expired, Log in again"});
        else
            return res.status(403).json({status:false,message:err.message});
      }
      const { email, id, role } = user.user
      if(!['admin', 'super_admin', 'root', 'bot'].includes(role)){
          return res.json({status:false, message: "You are not authorized to make this request" });
      }
        try {
            const authService = new AuthService();
            const auths = await authService.getAuthentication({ _id:id });
            if(!auths || auths.length == 0){
                return res.status(400).json({status:false, message: "User does not exist" });
            }
            // The role in the token can be up to 15 minutes old: use the one in the database,
            // so removing someone's admin role takes effect at once.
            if(!['admin', 'super_admin', 'root', 'bot'].includes(auths[0].role)){
                return res.status(403).json({status:false, message: "You are not authorized to make this request" });
            }
            req.auth = auths[0];
            next();
        }
        catch (error:any) {
          logger.error(`Error logging out: ${error}`)
          res.json({status:false, message: error.message });
        }
    });
};

export async function verifyAccessToken(token: string): Promise<any> {
  return new Promise((resolve) => {
    jwt.verify(token, config.accessToken, async (err, user) => {
      if (err) {
        // Optionally, you can handle different error types if needed
        let error = {status:false,message:`Token invalid: ${err.message}`}
        if (err.name === "TokenExpiredError") {
          console.warn("Token expired");
          error = {status:false,message:"Token Expired, Log in again"}          
        }
        resolve(error);
      }else {
        resolve(user);
      }
    });
  });
}