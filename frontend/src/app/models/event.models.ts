import { PoolState } from './pool.models';
import { PlayoffConfiguration } from './playoff.models';

export interface EventState {
  code: string;
  name: string;
  type: 'standard' | 'king-queen';
  pools: PoolState[];
  playoffs: PlayoffConfiguration[];
  revcoTournament: RevcoTournamentState | null;
  activePoolId: string | null;
  updatedAt: string | null;
}

export interface RevcoTournamentRound {
  groups: Array<[string[], string[]]>;
  scores: Array<Array<[number | null, number | null]>>;
  assignments?: RevcoGameAssignment[][];
}

export interface RevcoGameAssignment {
  teamAMen: [number, number];
  teamAWomen: [number, number];
  teamBMen: [number, number];
  teamBWomen: [number, number];
  workMan: number;
  workWoman: number;
}

export interface RevcoTournamentState {
  men: string[];
  women: string[];
  courtCount: number;
  rounds: RevcoTournamentRound[];
  updatedAt: string | null;
}
