export interface StarPlan {
  id: string;
  months: number;
  stars: number;
  title: string;
}

export const STAR_PLANS: StarPlan[] = [
  { id: '1m', months: 1, stars: 100, title: 'Premium — 1 month' },
  { id: '3m', months: 3, stars: 270, title: 'Premium — 3 months' },
  { id: '12m', months: 12, stars: 950, title: 'Premium — 12 months' },
];

export function getPlan(id: string): StarPlan | null {
  return STAR_PLANS.find((p) => p.id === id) || null;
}
