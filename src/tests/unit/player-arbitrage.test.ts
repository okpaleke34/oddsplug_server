import { formatArbitragesForWebView } from '../../utils/helpers';
import { arbPlayer, playerText, playerKey, offeredOdds } from '../../utils/player';
import { applyAlternatives } from '../../services/access.service';
import { richMessage, basicMessage } from '../../services/telegram-alerts.service';

const definitions = { p_assists: { name: 'Player total assists over/under' }, ft_ou25: { name: 'Total goals over/under 2.5' } };

const playerArb = (over = 'Kostas Sloukas', under = 'Sloukas, Kostas', line = 2.5, matchId = 'm1') => ({
  arbId: `a-${over}-${line}`, matchId, sport: 'Basketball', gameType: 'prematch', marketCode: 'p_assists', arbPercentage: 5.18,
  tournament: 'Euroleague', startAt: '1798553400',
  bookmakers: [
    { bookmaker: 'SportyBet', home: 'Panathinaikos', away: 'Olympiacos', market: 'ov', odd: 1.744, odds: { ov: 1.744, un: 1.837 }, link: 'https://a', player: { name: over, line } },
    { bookmaker: 'Betgr8', home: 'Panathinaikos BC', away: 'Olympiacos BC', market: 'un', odd: 2.65, odds: { ov: null, un: 2.65 }, link: 'https://b', player: { name: under, line } },
  ],
});
const normalArb = () => ({
  arbId: 'n1', matchId: 'm1', sport: 'Football', gameType: 'prematch', marketCode: 'ft_ou25', arbPercentage: 3.1,
  tournament: 'England > Premier League', startAt: '1798553400',
  bookmakers: [
    { bookmaker: 'SportyBet', home: 'Arsenal', away: 'Chelsea', market: 'ov', odd: 2.1, odds: { ov: 2.1, un: 1.8 }, link: 'https://a' },
    { bookmaker: 'Betgr8', home: 'Arsenal FC', away: 'Chelsea FC', market: 'un', odd: 2.05, odds: { ov: 1.9, un: 2.05 }, link: 'https://b' },
  ],
});

describe('player arbitrages: server formatting', () => {
  it('keeps each bookmaker\'s player and a null odd', () => {
    const [arb] = formatArbitragesForWebView([playerArb()], definitions);
    expect(arb.market.name).toBe('Player total assists over/under');
    expect(arb.bookmakers[0].player).toEqual({ name: 'Kostas Sloukas', line: 2.5 });
    expect(arb.bookmakers[1].player).toEqual({ name: 'Sloukas, Kostas', line: 2.5 });
    expect(arb.bookmakers[1].odds.ov).toBeNull();
  });

  it('leaves an arbitrage without player as it was (no player field added)', () => {
    const [arb] = formatArbitragesForWebView([normalArb()], definitions);
    expect(arb.bookmakers.every((b: any) => !('player' in b))).toBe(true);
    expect(arb.bookmakers[0].teams).toBe('Arsenal vs Chelsea');
    expect(arb.arbPercentage).toBe('3.10');
    expect(playerText(arb)).toBe('');
    expect(arbPlayer(arb.bookmakers)).toBeNull();
    expect(playerKey(arb)).toBe('');
  });

  it('shows the name without a comma, else turns "Last, First" around', () => {
    expect(playerText(playerArb())).toBe('Kostas Sloukas 2.5');
    expect(playerText(playerArb('Sloukas, Kostas', 'Kostas Sloukas'))).toBe('Kostas Sloukas 2.5');
    expect(playerText(playerArb('Sloukas, Kostas', 'Sloukas, Kostas', 24))).toBe('Kostas Sloukas 24');
  });

  it('leaves out a side the bookmaker does not offer', () => {
    expect(offeredOdds({ ov: null, un: 2.65 })).toEqual([['un', 2.65]]);
  });
});

describe('player arbitrages: one per player and line', () => {
  it('keeps two players (or two lines) of the same market as separate arbitrages', () => {
    const aliases = { Betgr8: 'Betgr8' , SportyBet: 'Football.com' };
    const out = applyAlternatives([playerArb('Kostas Sloukas'), playerArb('Kendrick Nunn', 'Nunn, Kendrick'), playerArb('Kostas Sloukas', 'Sloukas, Kostas', 3.5)], aliases);
    expect(out).toHaveLength(3);
  });

  it('still keeps one copy of the same player arbitrage read at two sites of a group, whatever the spelling', () => {
    const aliases = { SportyBet: 'Football.com' };
    const readAtSporty = playerArb('Kostas Sloukas');
    const readAtFootball = { ...playerArb('Sloukas, Kostas', 'Sloukas, Kostas'), arbId: 'other' };
    readAtFootball.bookmakers[0].bookmaker = 'Football.com';
    const out = applyAlternatives([readAtSporty, readAtFootball], aliases);
    expect(out).toHaveLength(1);
    expect(out[0].bookmakers[0].alternativeOf).toBeUndefined(); // the one read at the site they use
  });

  it('keeps the same rule for arbitrages without player', () => {
    const aliases = { SportyBet: 'Football.com' };
    const other = normalArb();
    other.bookmakers[0].bookmaker = 'Football.com';
    expect(applyAlternatives([normalArb(), other], aliases)).toHaveLength(1);
  });
});

describe('player arbitrages: Telegram', () => {
  const ready = (arb: any) => formatArbitragesForWebView([arb], definitions)[0];
  it('adds the player line and each bookmaker\'s own spelling, without null odds', () => {
    const rich = richMessage(ready(playerArb()), 'new').text;
    expect(rich).toContain('*Player*: Kostas Sloukas 2.5');
    expect(rich).toContain('_(Sloukas, Kostas)_');
    expect(rich).not.toContain('null');
    const basic = basicMessage(ready(playerArb()), 'new').text;
    expect(basic).toContain('*Player*: Kostas Sloukas 2.5');
    expect(basic).not.toContain('null');
  });
  it('has no player line for other arbitrages', () => {
    expect(richMessage(ready(normalArb()), 'new').text).not.toContain('Player');
    expect(basicMessage(ready(normalArb()), 'new').text).not.toContain('Player');
  });
});
