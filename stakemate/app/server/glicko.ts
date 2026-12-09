// Glicko-2 (Mark Glickman), updated after every game, as Lichess does.
// http://www.glicko.net/glicko/glicko2.pdf

export interface Glicko { rating: number; rd: number; vol: number }

export const START: Glicko = { rating: 1500, rd: 350, vol: 0.06 };
export const PROVISIONAL_RD = 110;
const TAU = 0.75, SCALE = 173.7178, MIN_RD = 45, MAX_RD = 350, EPS = 1e-6;

const g = (phi: number) => 1 / Math.sqrt(1 + (3 * phi * phi) / (Math.PI * Math.PI));
const E = (mu: number, muJ: number, phiJ: number) => 1 / (1 + Math.exp(-g(phiJ) * (mu - muJ)));

/** New rating for `p` after one game against `o`. score: 1 win, 0.5 draw, 0 loss. */
export function update(p: Glicko, o: Glicko, score: number): Glicko {
  const mu = (p.rating - 1500) / SCALE, phi = p.rd / SCALE;
  const muJ = (o.rating - 1500) / SCALE, phiJ = o.rd / SCALE;
  const gJ = g(phiJ), e = E(mu, muJ, phiJ);
  const v = 1 / (gJ * gJ * e * (1 - e));
  const delta = v * gJ * (score - e);

  // New volatility (Illinois algorithm, step 5 of the paper)
  const a = Math.log(p.vol * p.vol);
  const f = (x: number) => {
    const ex = Math.exp(x), d = phi * phi + v + ex;
    return (ex * (delta * delta - phi * phi - v - ex)) / (2 * d * d) - (x - a) / (TAU * TAU);
  };
  let A = a, B: number;
  if (delta * delta > phi * phi + v) B = Math.log(delta * delta - phi * phi - v);
  else { let k = 1; while (f(a - k * TAU) < 0) k++; B = a - k * TAU; }
  let fA = f(A), fB = f(B);
  for (let i = 0; i < 100 && Math.abs(B - A) > EPS; i++) {
    const C = A + ((A - B) * fA) / (fB - fA), fC = f(C);
    if (fC * fB <= 0) { A = B; fA = fB; } else fA /= 2;
    B = C; fB = fC;
  }
  const vol = Math.exp(A / 2);

  const phiStar = Math.sqrt(phi * phi + vol * vol);
  const phiNew = 1 / Math.sqrt(1 / (phiStar * phiStar) + 1 / v);
  const muNew = mu + phiNew * phiNew * gJ * (score - e);
  return {
    rating: Math.max(400, muNew * SCALE + 1500),
    rd: Math.min(MAX_RD, Math.max(MIN_RD, phiNew * SCALE)),
    vol,
  };
}

/** Rating used for matchmaking: the higher of the current rating and the recent peak minus 100,
 *  so losing on purpose can't drag an account into weaker opponents (anti-sandbagging). */
export const matchRating = (rating: number, peak: number) => Math.max(rating, peak - 100);
