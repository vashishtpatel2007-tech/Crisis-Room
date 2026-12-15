// Shapes from API.md (Round 3 Investment API)

export interface RosterEntry {
  teamId: string;
  name: string;
  round2Xp: number;
  token: string;
}

export interface StartedTeam {
  teamId: string;
  name: string;
  round2Xp: number;
  startingBudget: number;
  remainingBudget: number;
}

export interface BudgetInfo extends StartedTeam {
  maxBid: number;
}

export interface BidReceipt {
  bidId: number;
  bidderTeamId: string;
  targetTeamId: string;
  amount: number;
  remainingBudget: number;
}

export interface ResultRow {
  teamId: string;
  name: string;
  totalInvestment: number;
}

export interface CapDetail {
  code: 'BID_CAP_EXCEEDED';
  remainingBudget: number;
  maxBid: number;
}
