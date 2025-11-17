
// const ServiceContainer = require('./BookmakerMarketServiceContainer');
// const CryptoJS = require('crypto-js');
// const { hashID } = require("./functions");
import CryptoJS from 'crypto-js';
import ServiceContainer from './BookmakerMarketServiceContainer';

 interface IMarketObj {
    condition: [string, string][];
    name: string;
    outcomes_identifier: any[];
    outcomes_odd: any[]; 
}


// exports.bookmakersServiceContainer = bookmakersServiceContainer;

const hashID = (value) => 
  CryptoJS.MD5(JSON.stringify(value)).toString(CryptoJS.enc.Hex);

const round = (value: number, decimals: number): number => {
    return Number(Math.round(Number(value + 'e' + decimals)) + 'e-' + decimals);
}

// {
//     "id":"ee975cf502a863bab8b36643c3d9d0df",
//     "background":"bg-success",
//     "condition":[
//        [
//           "description",
//           "1x2"
//        ],
//        [
//           "specifiers",
//           ""
//        ]
//     ],
//     "outcomes_identifier":[
//        [
//           [
//              "description",
//              "Home"
//           ]
//        ],
//        [
//           [
//              "description",
//              "Draw"
//           ]
//        ],
//        [
//           [
//              "description",
//              "Away"
//           ]
//        ]
//     ],
//     "outcomes_odd":[
//        "1.09",
//        "8.20",
//        "20.00"
//     ]
// }

//  type ITranslatedMarket = {
//     id: string; //id to identify a market
//     name: string; //The name that will be displayed as the market name. Only used for displaying to admin
//     background: string; //Background color to show admin that this is done or not
//     condition: [string, string][]; //Condition for the market. This is the if statement condition
//     outcomes_identifier: [string[]][]; //Different outcomes that are in the market
//     outcomes_odd: string[]; //The odds for the outcomes
//  }

function translateMSportMarket(bookmakerMarkets) {
//   bookmakerMarkets = bookmakerMarkets["data"]["markets"]
  bookmakerMarkets = bookmakerMarkets.data.markets
  const readableMarket: any[] = [];
  for (let i = 0; i < bookmakerMarkets.length; i++) {
      const market = bookmakerMarkets[i];
      let name = market.specifiers.trim()?` (${market.specifiers})`:'';
      name = market.description + name;
      const marketObj:IMarketObj = { 
          condition: [
              ['description', market.description],
              ['specifiers', market.specifiers],
          ],
          name,
          outcomes_identifier: [],
          outcomes_odd: [],
      };
      for (let j = 0; j < market.outcomes.length; j++) {
          const outcome = market.outcomes[j];
          const marketIdentifier = [['description', outcome.description]];
          marketObj.outcomes_identifier.push(marketIdentifier);
          marketObj.outcomes_odd.push(outcome.odds);
      }
      if (
          marketObj.outcomes_identifier.length > 1 &&
          marketObj.outcomes_identifier.length <= 3
      ) {
          readableMarket.push({
              id: hashID(marketObj),
              background: '',
              ...marketObj,
          });
      }
  }
  return readableMarket;
}

function translateFrapapaMarket(bookmakerMarkets) {

  bookmakerMarkets = bookmakerMarkets.markets
  const readableMarket: any[] = [];
  for (let i = 0; i < bookmakerMarkets.length; i++) {
      const market = bookmakerMarkets[i];
      let name = market.specifier.trim()?` (${market.specifier})`:'';
      name = market.marketName + name;
      const marketObj:IMarketObj = { 
          condition: [
              ['marketName', market.marketName],
              ['specifier', market.specifier],
          ],
          name,
          outcomes_identifier: [],
          outcomes_odd: [],
      };
      for (let j = 0; j < market.outcomes.length; j++) {
          const outcome = market.outcomes[j];
          const marketIdentifier = [['displayName', outcome.displayName]];
          marketObj.outcomes_identifier.push(marketIdentifier);
        //   marketObj.outcomes_odd.push(round(outcome.odds,2));
          marketObj.outcomes_odd.push(round(outcome.odds,2));
      }
      if (
          marketObj.outcomes_identifier.length > 1 &&
          marketObj.outcomes_identifier.length <= 3
      ) {
          readableMarket.push({
              id: hashID(marketObj),
              background: '',
              ...marketObj,
          });
      }
  }
//   console.log(readableMarket[0])
  return readableMarket;
}

function translateN1betMarket(bookmakerMarkets) {

    const readableMarket: any[] = [];
  for (let i = 0; i < bookmakerMarkets.length; i++) {
    const market = bookmakerMarkets[i];
    if (
        market.outcomes.length > 1 &&
        market.outcomes.length <= 3
    ){
    }
    else{
        continue;
    }

    // Remove all player markets
    if(market.market_groups.includes("all") && market.market_groups.includes("player")){
        continue;
    }
    // The market specifier contains the handicap value with other values, we need to extract the handicap value
    const specifierMatch = market.specifier.match(/hcp=([+-]?\d+(\.\d+)?)/);
    const hcpValue =  specifierMatch ? specifierMatch[1] : null;

    let name = hcpValue?` (${hcpValue})`:'';
    name = market.name + name;
    const marketObj:IMarketObj = { 
        condition: [
            ['name', market.name],
            // ['specifier', hcpValue],
        ],
        name,
        outcomes_identifier: [],
        outcomes_odd: [],
    };
    if(hcpValue){
        marketObj.condition.push(['specifier', "hcp="+hcpValue]);
    }



    for (let j = 0; j < market.outcomes.length; j++) {
        const outcome = market.outcomes[j];
        const marketIdentifier = [['name', outcome.name]];
        marketObj.outcomes_identifier.push(marketIdentifier);
        marketObj.outcomes_odd.push(outcome.odds/1000);
    }

    readableMarket.push({
        id: hashID(marketObj),
        background: '',
        ...marketObj,
    });
  }
    //   console.log(readableMarket[13].condition)
    //   console.log(readableMarket[13].name)
    return readableMarket;
}

function translateLivescorebetMarket(bookmakerMarkets) {
    const readableMarket: any[] = [];
    bookmakerMarkets = bookmakerMarkets.event.markets
    // console.log(bookmakerMarkets.length)
    let marketCount = 0;
    for (let i = 0; i < bookmakerMarkets.length; i++) {
      const market = bookmakerMarkets[i];
      if (
        market.selections.length > 1 &&
        market.selections.length <= 3
      ){
        marketCount += 1;
      }
      else{
        continue;
      }

      const marketObj:IMarketObj = { 
          condition: [
              ['name', market.name],
              ['marketKind', market.marketKind],
          ],
          name: market.name,
          outcomes_identifier: [],
          outcomes_odd: [],
      };

        for (let j = 0; j < market.selections.length; j++) {
            const outcome = market.selections[j];
            const outcomesIdentifier = [['name', outcome.name]];
            marketObj.outcomes_identifier.push(outcomesIdentifier);
        //   marketObj.outcomes_odd.push(round(outcome.odds,2));
            marketObj.outcomes_odd.push(outcome.odds);
        }
        readableMarket.push({
            id: hashID(marketObj),
            background: '',
            ...marketObj,
        });
    //   console.log(market)
    }
    // console.log({marketCount})
    // const id = 12
    // console.log(readableMarket[id])
    // console.log(readableMarket[id]["outcomes_identifier"])
    return readableMarket;
}

// function searchObject1(obj, key, value) {
//     // console.log(Object.values(obj).length)
//     for (let i = 0; i < Object.values(obj).length; i++) {
//         // console.log( Object.values(obj)[i][key],"\n\n")
//         if (Object.values(obj)[i][key] === value) {
//             return Object.values(obj)[i];
//         }
//     }
//     return null;
// }

// function preprocessData(data, key) {
//     const map = new Map();
//     for (const item of Object.values(data)) {
//         if (item[key] !== undefined) {
//             map.set(item[key], item);
//         }
//     }
//     return map;
// }
interface DataItem {
    [key: string]: string | number | undefined;
}
function preprocessData(data: Record<string, DataItem>, key: string): Map<string | number, DataItem> {
    const map = new Map<string | number, DataItem>();
    for (const item of Object.values(data)) {
        if (item[key] !== undefined) {
            map.set(item[key] as string | number, item);
        }
    }
    return map;
}

function searchObject(preprocessedData, value) {
    return preprocessedData.get(value) || null;
}
        
function translateSurebet247Market(bookmakerMarkets) {
    const readableMarket:any[] = [];
    bookmakerMarkets = bookmakerMarkets["scs"]
    const mappedMarket = require(`../../assets/bookmakers/surebet247.mapped_markets.json`)
    // console.log(mappedMarket)
    // console.log(bookmakerMarkets.length)
    let marketCount = 0;
    for (let i = 0; i < bookmakerMarkets.length; i++) {
        const market = bookmakerMarkets[i];
        // console.log({market})
        if (
        market.eqs.length > 1 &&
        market.eqs.length <= 3
        ){
            marketCount += 1;
        }
        else{
            continue;
        }

        // const marketDef = searchObject(mappedMarket, "cs", 15)
        const key = 'cs';
        const valueToFind = market.cs;

        // Preprocess the data
        const preprocessedData = preprocessData(mappedMarket, key);

        // Search the preprocessed data
        const marketDef = searchObject(preprocessedData, valueToFind);

        if(!marketDef){
            continue;
        }
        // console.log(marketDef)

        const marketObj:IMarketObj = { 
            condition: [
                ['cs', market.cs],
            ],
            name: marketDef["ds"],
            outcomes_identifier: [],
            outcomes_odd: [],
        };

        for (let j = 0; j < market.eqs.length; j++) {
            const outcome = market.eqs[j];
            const outcomesIdentifier = [['ce', outcome.ce]];
            marketObj.outcomes_identifier.push(outcomesIdentifier);
        //   marketObj.outcomes_odd.push(round(outcome.odds,2));
            marketObj.outcomes_odd.push(outcome.q/100);
        }
        readableMarket.push({
            id: hashID(marketObj),
            background: '',
            ...marketObj,
        });
    //   console.log(market)
    }
    // console.log({marketCount})
    // const id = 12
    // console.log(readableMarket[id])
    // console.log(readableMarket[id]["outcomes_identifier"])
    // console.log(readableMarket)
    return readableMarket;
}




const bookmakersServiceContainer = new ServiceContainer();
bookmakersServiceContainer.register('msport', translateMSportMarket);
bookmakersServiceContainer.register('frapapa', translateFrapapaMarket);
bookmakersServiceContainer.register('n1bet', translateN1betMarket);
bookmakersServiceContainer.register('livescorebet', translateLivescorebetMarket);
bookmakersServiceContainer.register('surebet247', translateSurebet247Market);

const translateMarket = translateSurebet247Market;

export { bookmakersServiceContainer, translateMarket };

// import ServiceContainer from "./BookmakerMarketServiceContainer";
// import { hashID } from "./marketMatch";

// const bookmakersServiceContainer = new ServiceContainer();
// bookmakersServiceContainer.register('msport', translateMSportsMarket);
// bookmakersServiceContainer.register('bookmaker2', function2);
// bookmakersServiceContainer.register('bookmaker3', function3);

// export default bookmakersServiceContainer;

// function translateMSportsMarket(bookmakerMarkets: any){
//     const readableMarket: any[] = [];
//     for (let i = 0; i < bookmakerMarkets.length; i++) {
//       const market = bookmakerMarkets[i];
//       const marketObj: IBookmakerType = {
//         condition: [
//           ['description', market.description],
//           ['specifiers', market.specifiers],
//         ],
//         // "outcomes_identifier":[["description", ""]]
//         outcomes_identifier: [],
//         outcomes_odd: [],
//       };
//       for (let j = 0; j < market.outcomes.length; j++) {
//         const outcome = market.outcomes[j];
//         // Add more ways to identify the odd if needed
//         // const marketIdentifier = [["description",outcome.description],["odd",outcome.odds]]
//         const marketIdentifier = [['description', outcome.description]];
//         marketObj.outcomes_identifier.push(marketIdentifier);
//         marketObj.outcomes_odd.push(outcome.odds);
//       }
//       if (
//         marketObj.outcomes_identifier.length > 1 &&
//         marketObj.outcomes_identifier.length <= 3
//       ) {
//         // Add markets with 2 or 3 outcomes
//         readableMarket.push({
//           id: hashID(marketObj),
//           background: '',
//           ...marketObj,
//         });
//       }
//     }
//     return readableMarket;
// };


// function function2(data: any): void {
//     console.log('Function 2 called with data:', data);
//     // Implementation for bookmaker2
// }

// function function3(data: any): void {
//     console.log('Function 3 called with data:', data);
//     // Implementation for bookmaker3
// }

