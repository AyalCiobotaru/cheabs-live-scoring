import { RevcoGameAssignment } from '../models/event.models';

interface GenderSchedule {
  pairings: Array<[[number, number], [number, number]]>;
  workers: number[];
}

export function shuffleValues<T>(values: T[]): T[] {
  const copy = [...values];
  for (let index = copy.length - 1; index > 0; index -= 1) {
    const other = Math.floor(Math.random() * (index + 1));
    [copy[index], copy[other]] = [copy[other], copy[index]];
  }
  return copy;
}

export function generateCourtAssignments(
  size: number,
  pairedEntries: boolean,
  seededPools = false
): RevcoGameAssignment[] {
  if (seededPools) return generateSeededPoolAssignments(size);
  return pairedEntries ? generatePairedAssignments(size) : generateIndividualAssignments(size);
}

function generateSeededPoolAssignments(size: number): RevcoGameAssignment[] {
  if (size !== 4) throw new Error('Seeded Cupid Shuffle pools require exactly four pairs.');
  return [
    [[0, 1], [2, 3]],
    [[0, 2], [1, 3]],
    [[0, 3], [1, 2]]
  ].map(([teamA, teamB]) => ({
    teamAMen: teamA as [number, number],
    teamAWomen: teamA as [number, number],
    teamBMen: teamB as [number, number],
    teamBWomen: teamB as [number, number]
  }));
}

function generateIndividualAssignments(size: number): RevcoGameAssignment[] {
  let best: RevcoGameAssignment[] | null = null;
  let bestScore = Number.NEGATIVE_INFINITY;
  for (let attempt = 0; attempt < 80; attempt += 1) {
    const menSchedule = genderSchedule(shuffleValues(Array.from({ length: size }, (_, index) => index)));
    const womenSchedule = genderSchedule(shuffleValues(Array.from({ length: size }, (_, index) => index)));
    if (!menSchedule || !womenSchedule) continue;
    for (let alignment = 0; alignment < 80; alignment += 1) {
      const candidate = menSchedule.pairings.map((menPairing, game) => {
        const womenPairing = [...womenSchedule.pairings[game]] as [[number, number], [number, number]];
        if (Math.random() < 0.5) womenPairing.reverse();
        return {
          teamAMen: menPairing[0],
          teamAWomen: womenPairing[0],
          teamBMen: menPairing[1],
          teamBWomen: womenPairing[1],
          workMan: menSchedule.workers[game],
          workWoman: womenSchedule.workers[game]
        };
      });
      const score = assignmentDiversity(candidate);
      if (score > bestScore) {
        best = candidate;
        bestScore = score;
      }
    }
  }
  if (!best) throw new Error(`Unable to generate a valid ${size}-player schedule.`);
  return best;
}

function generatePairedAssignments(size: number): RevcoGameAssignment[] {
  for (let attempt = 0; attempt < 80; attempt += 1) {
    const schedule = genderSchedule(shuffleValues(Array.from({ length: size }, (_, index) => index)));
    if (!schedule) continue;
    const additionalWorkers = size >= 7 ? secondWorkers(schedule) : null;
    if (size >= 7 && !additionalWorkers) continue;
    return schedule.pairings.map((pairing, game) => ({
      teamAMen: pairing[0],
      teamAWomen: pairing[0],
      teamBMen: pairing[1],
      teamBWomen: pairing[1],
      workMan: schedule.workers[game],
      workWoman: schedule.workers[game],
      ...(additionalWorkers
        ? { secondWorkMan: additionalWorkers[game], secondWorkWoman: additionalWorkers[game] }
        : {})
    }));
  }
  throw new Error(`Unable to generate a valid ${size}-pair schedule.`);
}

function secondWorkers(schedule: GenderSchedule): number[] | null {
  const size = Math.max(...schedule.workers) + 1;
  const initialCounts = Array.from({ length: size }, () => 0);
  schedule.workers.forEach((worker) => initialCounts[worker] += 1);
  const totalWorkAssignments = schedule.pairings.length * 2;
  const baseTarget = Math.floor(totalWorkAssignments / size);
  const higherTargetCount = totalWorkAssignments % size;
  for (let attempt = 0; attempt < 80; attempt += 1) {
    const higherTargets = new Set(shuffleValues(Array.from({ length: size }, (_, index) => index)).slice(0, higherTargetCount));
    const remaining = initialCounts.map((count, index) => baseTarget + Number(higherTargets.has(index)) - count);
    if (remaining.some((count) => count < 0)) continue;
    const result = Array.from({ length: schedule.pairings.length }, () => -1);
    const search = (game: number): boolean => {
      if (game === schedule.pairings.length) return remaining.every((count) => count === 0);
      const unavailable = new Set([
        ...schedule.pairings[game][0],
        ...schedule.pairings[game][1],
        schedule.workers[game]
      ]);
      const candidates = shuffleValues(Array.from({ length: size }, (_, index) => index))
        .filter((index) => !unavailable.has(index) && remaining[index] > 0)
        .sort((left, right) => remaining[right] - remaining[left]);
      for (const candidate of candidates) {
        result[game] = candidate;
        remaining[candidate] -= 1;
        if (search(game + 1)) return true;
        remaining[candidate] += 1;
      }
      result[game] = -1;
      return false;
    };
    if (search(0)) return result;
  }
  return null;
}

function genderSchedule(order: number[]): GenderSchedule | null {
  const pairings = uniquePartnerPairings(order);
  if (!pairings) return null;
  if (order.length !== 8) return { pairings, workers: order };
  const usedPartners = new Set(pairings.flatMap((game) => game.map(partnerKey)));
  const extraPlayers = shuffleValues(order);
  const firstPlayers = extraPlayers.slice(0, 4);
  const secondPlayers = extraPlayers.slice(4);
  const firstPairing = unusedPairing(firstPlayers, usedPartners);
  if (!firstPairing) return null;
  firstPairing.forEach((pair) => usedPartners.add(partnerKey(pair)));
  const secondPairing = unusedPairing(secondPlayers, usedPartners);
  if (!secondPairing) return null;
  return {
    pairings: [...pairings, firstPairing, secondPairing],
    workers: [...order, shuffleValues(secondPlayers)[0], shuffleValues(firstPlayers)[0]]
  };
}

function unusedPairing(players: number[], usedPartners: Set<string>): [[number, number], [number, number]] | null {
  const options = shuffleValues<Array<[number, number]>>([
    [[players[0], players[1]], [players[2], players[3]]],
    [[players[0], players[2]], [players[1], players[3]]],
    [[players[0], players[3]], [players[1], players[2]]]
  ]) as Array<[[number, number], [number, number]]>;
  return options.find((option) => option.every((pair) => !usedPartners.has(partnerKey(pair)))) ?? null;
}

function partnerKey(pair: [number, number]): string {
  return [...pair].sort((left, right) => left - right).join(':');
}

function uniquePartnerPairings(order: number[]): Array<[[number, number], [number, number]]> | null {
  const used = new Set<string>();
  const result: Array<[[number, number], [number, number]]> = [];
  const search = (game: number): boolean => {
    if (game === order.length) return true;
    const players = [1, 2, 3, 4].map((offset) => order[(game + offset) % order.length]);
    const options = shuffleValues<Array<[number, number]>>([
      [[players[0], players[1]], [players[2], players[3]]],
      [[players[0], players[2]], [players[1], players[3]]],
      [[players[0], players[3]], [players[1], players[2]]]
    ]) as Array<[[number, number], [number, number]]>;
    for (const option of options) {
      const keys = option.map(partnerKey);
      if (keys.some((key) => used.has(key))) continue;
      keys.forEach((key) => used.add(key));
      result.push(option);
      if (search(game + 1)) return true;
      result.pop();
      keys.forEach((key) => used.delete(key));
    }
    return false;
  };
  return search(0) ? result : null;
}

function assignmentDiversity(assignments: RevcoGameAssignment[]): number {
  const teammateCounts = new Map<string, number>();
  const opponentCounts = new Map<string, number>();
  const count = (map: Map<string, number>, left: string, right: string) => {
    const key = [left, right].sort().join(':');
    map.set(key, (map.get(key) ?? 0) + 1);
  };
  for (const game of assignments) {
    const teamA = [...game.teamAMen.map((id) => `m${id}`), ...game.teamAWomen.map((id) => `w${id}`)];
    const teamB = [...game.teamBMen.map((id) => `m${id}`), ...game.teamBWomen.map((id) => `w${id}`)];
    for (const team of [teamA, teamB]) {
      for (let left = 0; left < team.length; left += 1) {
        for (let right = left + 1; right < team.length; right += 1) count(teammateCounts, team[left], team[right]);
      }
    }
    for (const left of teamA) for (const right of teamB) count(opponentCounts, left, right);
  }
  const repeats = (counts: Map<string, number>) =>
    [...counts.values()].reduce((total, value) => total + Math.max(0, value - 1) ** 2, 0);
  return -(repeats(teammateCounts) * 10 + repeats(opponentCounts));
}
