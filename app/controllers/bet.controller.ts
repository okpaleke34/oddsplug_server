import { Request, Response } from 'express';
import ArbitrageService from '../services/arbitrage.service';
import logger from '../utils/logger';
import {formatArbitragesForWebView, groupBySport, filterArbitragesByUserSettings, anonymizeData } from "../utils/helpers";
import UtilityService from '../services/utility.service';
import { verifyAccessToken } from '../middlewares/auth.middleware';
import mongoose from 'mongoose';
import UserSettingService from '../services/user-setting.service';
import { IUserSetting } from '../infrastructure/mongodb/models/user-setting.model';


// export const authenticateUserToken = async (req, res, next) => {
//   const authHeader = req.headers.authorization;
//   const token = authHeader && authHeader.split(' ')[1];
//   if (token == null) return res.sendStatus(401);
  
//   jwt.verify(token, config.accessToken, async (err, user) => {
//     if (err){
//       // console.log({err})
//       if(err.name == "TokenExpiredError")
//           return res.status(403).json({status:false,message:"Token Expired, Log in again"});
//       else
//           return res.status(403).json({status:false,message:err.message});
//     }
//     const { email, id } = user.user
//       try {
//           const authService = new AuthService();
//           const auths = await authService.getAuthentication({ _id:id });
//           if(!auths || auths.length == 0){
//               res.status(400).json({status:false, message: "User does not exist" });
//           }
//           req.auth = auths[0];
//           next();
//       }  
//       catch (error:any) {
//           logger.error(`Error logging out: ${error}`)
//           res.json({status:false, message: error.message });
//       }
//   });
// };



export const fetchArbitrages = async (req: Request, res: Response) => {
  try {

    const authHeader = req.headers['x-authorization'] as string;
    const token = authHeader && authHeader.split(' ')[1];
    // console.log({  token });
    // console.log(req.headers)
    const user = await verifyAccessToken(token as string);
    let authId = user?.user?.id;
    let isUserLoggedIn = false;
    let userSetting: null | IUserSetting = null;
    if(authId){
      isUserLoggedIn = true;
      authId = new mongoose.Types.ObjectId(authId as string);
      // console.log({ authId });
      const userSettingService = new UserSettingService();
      const usersSetting = await userSettingService.getUserSetting({authId});
      if(usersSetting && usersSetting.length > 0){
        userSetting = usersSetting[0];
      }
    } 
    // if (user) {
    //   console.log({ user });
    // }
    const {sport,gameType} = req.body;
    const filter:any = {gameType,status:1}
    if(sport != "All")
      filter.sport = sport

    // console.log({filter})
    const arbitrageService = new ArbitrageService();
    const activeArbitrages = await arbitrageService.getActiveArbitrages(filter);
    const utilityService = new UtilityService();
    let organizedArbitrages = {}
    if(sport == "All"){
      organizedArbitrages = groupBySport(activeArbitrages)
    }
    else{
      organizedArbitrages = {[sport]:activeArbitrages}
    }
    let webReadyArbitrages:any[] = []
    // Loop through the matches to put the market definitions on the arbitrages
    // TODO: Make the market definition to be added while the arbitrage is being saved so that it will save time it will use to handle this part of code
    for(const sportName in organizedArbitrages){
      if (organizedArbitrages.hasOwnProperty(sportName)) {
        const marketDefinitionName = `market_definition_${sportName}`.toLowerCase().replace(/ /g,"_")
        // console.log(marketDefinitionName)
        const marketDefinitions = await utilityService.getUtilityByName(marketDefinitionName);
        if (marketDefinitions) {          
          const sportWebReadyArbitrages = formatArbitragesForWebView(organizedArbitrages[sportName],marketDefinitions.data);
          webReadyArbitrages = [...webReadyArbitrages,...sportWebReadyArbitrages]
        }
        else{
          logger.error(`Market definitions not found on ${sportName}`)
        }
      }
    }
    // console.log({webReadyArbitrages})

    if(!isUserLoggedIn){
      webReadyArbitrages = anonymizeData(webReadyArbitrages);
    }
    else{
      const {bookmakers, sports, clonedBookmakers} = userSetting as IUserSetting;

      // const allowedFilter = {bookmakers:["22Bet",...bookmakers], sports:['Table Tennis'], clonedBookmakers}
      // const filteredData = filterArbitragesByUserSettings(webReadyArbitrages, allowedFilter);
      const filteredData = filterArbitragesByUserSettings(webReadyArbitrages, {bookmakers, sports, clonedBookmakers});
      // const filteredData = filterArbitragesByUserSettings(webReadyArbitrages, {bookmakers:["22Bet",...bookmakers], sports, clonedBookmakers});
      // console.log("Length of filtered data: ", filteredData.length);
      // console.log("Length of original data: ", webReadyArbitrages.length);
      // console.log(clonedBookmakers)
      // console.log({userSetting,clonedBookmakers})
      webReadyArbitrages = filteredData;
    }

    res.status(200).json({"status":true,data:webReadyArbitrages});
  }
  catch (error: any) {
    logger.error(error.message);
    res.status(500).json({ message: error.message });    
  }
};