export interface CourtStanding {
  name: string;
  wins: number;
  losses: number;
  differential: number;
  pointsFor: number;
  lot: number;
}

export function compareCourtStandings(left: CourtStanding, right: CourtStanding): number {
  return right.wins - left.wins
    || right.differential - left.differential
    || right.pointsFor - left.pointsFor
    || left.lot - right.lot;
}

export function courtPoolSizes(entryCount: number, courtCount: number): number[] {
  const base = Math.floor(entryCount / courtCount);
  const remainder = entryCount % courtCount;
  return Array.from({ length: courtCount }, (_, index) => base + Number(index < remainder));
}

export function courtGameCount(entryCount: number, seededPools = false): number {
  return seededPools ? 3 : entryCount === 8 ? 10 : entryCount;
}

export function courtExchangeCount(upperCount: number, lowerCount: number): number {
  return upperCount === 8 && lowerCount === 8 ? 3 : 2;
}
