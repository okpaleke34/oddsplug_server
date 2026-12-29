// ---------------------------------------------------------------------------------------------------------
// Player arbitrages (basketball / American football player markets such as p_assists): each bookmaker entry
// has `player: {name, line}`. The engine already matched the players, so names are never compared, only shown.
// ---------------------------------------------------------------------------------------------------------
const flipCommaName = (name: string) => {
  const [last, ...rest] = name.split(',');
  const first = rest.join(' ').trim();
  return first ? `${first} ${last.trim()}` : last.trim();
};

/** The player and line of a player arbitrage, or null for any other arbitrage. Prefers a name without a comma. */
export const arbPlayer = (bookmakers: any[] | undefined): { name: string; line: number | null } | null => {
  const books = Array.isArray(bookmakers) ? bookmakers : [];
  if (!books[0]?.player) return null;
  const named = books.filter((b) => typeof b?.player?.name === 'string' && b.player.name.trim());
  if (!named.length) return null;
  const plain = named.find((b) => !b.player.name.includes(','));
  const name = (plain ? plain.player.name : flipCommaName(named[0].player.name)).replace(/\s+/g, ' ').trim();
  const line = Number(books[0].player.line ?? named[0].player.line);
  return { name, line: Number.isFinite(line) ? line : null };
};

/** "Kostas Sloukas 2.5", or '' for an arbitrage without a player. */
export const playerText = (arb: any) => {
  const player = arbPlayer(arb?.bookmakers);
  if (!player) return '';
  return player.line === null ? player.name : `${player.name} ${player.line}`;
};

/** The same for "Kostas Sloukas" and "Sloukas, Kostas" (word order, case and punctuation ignored), with the line. */
export const playerKey = (arb: any) => {
  const player = arbPlayer(arb?.bookmakers);
  if (!player) return '';
  const words = player.name.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/).filter(Boolean).sort();
  return `${words.join(' ')}@${player.line ?? ''}`;
};

/** A bookmaker's odds for a message: "ov 1.744"-style pairs, leaving out a side the bookmaker does not offer (null). */
export const offeredOdds = (odds: any) => Object.entries(odds ?? {}).filter(([, v]) => v !== null && v !== undefined);
