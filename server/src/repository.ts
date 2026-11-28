import { awardedStars, leaderboardLimit, newProfile, purchaseUpgrade } from '../../src/backfire/progression'
import type { Leaderboard, Levels, Profile, Rewards } from '../../src/backfire/progression'
import type { Weapon } from '../../src/backfire/rules'

export interface Query {
  query<Row extends Record<string, unknown> = Record<string, unknown>>(sql: string, values?: unknown[]): Promise<{ rows: Row[] }>
}
export interface Database extends Query {
  transaction<T>(work: (tx: Query) => Promise<T>): Promise<T>
}

type PlayerRow = { wallet: string; name: string; coins: number; stars: number; levels: Levels; tutorial_complete: boolean }
const profile = (row: PlayerRow): Profile => ({
  coins: row.coins, stars: row.stars, levels: row.levels,
  ...(row.tutorial_complete ? { tutorialComplete: true } : {})
})

export class Repository {
  constructor(private readonly db: Database) {}

  async setup() {
    await this.db.query(`
      CREATE TABLE IF NOT EXISTS backfire_players (
        wallet text PRIMARY KEY, name text NOT NULL, coins integer NOT NULL DEFAULT 0 CHECK (coins >= 0),
        stars integer NOT NULL DEFAULT 0 CHECK (stars >= 0), levels jsonb NOT NULL,
        best_stars integer NOT NULL DEFAULT 0, best_ms integer NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS backfire_rounds (
        id uuid PRIMARY KEY, wallet text NOT NULL REFERENCES backfire_players(wallet),
        stars integer NOT NULL CHECK (stars BETWEEN 0 AND 3), combat_ms integer NOT NULL,
        hits integer NOT NULL, coins integer NOT NULL, completed_at timestamptz NOT NULL DEFAULT now()
      );
      ALTER TABLE backfire_rounds ADD COLUMN IF NOT EXISTS star_multiplier smallint NOT NULL DEFAULT 1
        CHECK (star_multiplier BETWEEN 1 AND 3);
      ALTER TABLE backfire_players ADD COLUMN IF NOT EXISTS tutorial_complete boolean NOT NULL DEFAULT false;
      CREATE INDEX IF NOT EXISTS backfire_rank ON backfire_players (stars DESC, best_stars DESC, best_ms, wallet)
        WHERE stars > 0
    `)
  }

  async player(wallet: string, name: string) {
    const result = await this.db.query<PlayerRow>(`
      INSERT INTO backfire_players (wallet, name, levels) VALUES ($1, $2, $3)
      ON CONFLICT (wallet) DO UPDATE SET name = EXCLUDED.name
      RETURNING *
    `, [wallet, name, JSON.stringify(newProfile().levels)])
    return profile(result.rows[0])
  }

  async completeTutorial(wallet: string) {
    await this.db.query('UPDATE backfire_players SET tutorial_complete = true WHERE wallet = $1 AND NOT tutorial_complete',
      [wallet])
  }

  async settle(wallet: string, id: string, reward: Rewards) {
    return this.db.transaction(async tx => {
      const round = await tx.query(`
        INSERT INTO backfire_rounds (id, wallet, stars, combat_ms, hits, coins, star_multiplier)
        VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT (id) DO NOTHING RETURNING id
      `, [id, wallet, reward.stars, reward.combatMs, reward.hits, reward.coins, reward.starMultiplier ?? 1])
      if (round.rows.length) {
        const result = await tx.query<PlayerRow>(`
          UPDATE backfire_players SET
            coins = coins + $2, stars = stars + $5,
            best_ms = CASE WHEN $3 > 0 AND ($3 > best_stars OR ($3 = best_stars AND $4 < best_ms)) THEN $4 ELSE best_ms END,
            best_stars = greatest(best_stars, $3)
          WHERE wallet = $1 RETURNING *
        `, [wallet, reward.coins, reward.stars, reward.combatMs, awardedStars(reward)])
        return profile(result.rows[0])
      }
      return this.readProfile(tx, wallet)
    })
  }

  async upgrade(wallet: string, weapon: Weapon, expectedLevel: number) {
    return this.db.transaction(async tx => {
      const current = await this.readProfile(tx, wallet, true)
      const updated = purchaseUpgrade(current, weapon, expectedLevel)
      if (!updated) return { profile: current, bought: false }
      await tx.query('UPDATE backfire_players SET coins = $2, levels = $3 WHERE wallet = $1',
        [wallet, updated.coins, JSON.stringify(updated.levels)])
      return { profile: updated, bought: true }
    })
  }

  async leaderboard(wallet: string): Promise<Leaderboard> {
    const result = await this.db.query<PlayerRow & { rank: number }>(`
      WITH leaders AS (
        SELECT wallet, name, stars, best_stars, best_ms
        FROM backfire_players WHERE stars > 0
        ORDER BY stars DESC, best_stars DESC, best_ms, wallet
        LIMIT $2
      )
      SELECT wallet, name, stars,
        row_number() OVER (ORDER BY stars DESC, best_stars DESC, best_ms, wallet)::integer AS rank
      FROM leaders
      UNION ALL
      -- Each tie-break counts a disjoint range of the rank index.
      SELECT mine.wallet, mine.name, mine.stars, (1 + (
        SELECT count(*) FROM backfire_players AS ahead
        WHERE ahead.stars > 0 AND ahead.stars > mine.stars
      ) + (
        SELECT count(*) FROM backfire_players AS ahead
        WHERE ahead.stars > 0 AND ahead.stars = mine.stars AND ahead.best_stars > mine.best_stars
      ) + (
        SELECT count(*) FROM backfire_players AS ahead
        WHERE ahead.stars > 0 AND ahead.stars = mine.stars AND ahead.best_stars = mine.best_stars
          AND (ahead.best_ms, ahead.wallet) < (mine.best_ms, mine.wallet)
      ))::integer AS rank
      FROM backfire_players AS mine
      WHERE mine.wallet = $1 AND mine.stars > 0
        AND NOT EXISTS (SELECT 1 FROM leaders WHERE leaders.wallet = mine.wallet)
      ORDER BY rank
    `, [wallet, leaderboardLimit])
    const entries = result.rows.map(row => ({ rank: row.rank, name: row.name, stars: row.stars, wallet: row.wallet }))
    const own = entries.find(row => row.wallet === wallet)
    return { top: entries.filter(row => row.rank <= leaderboardLimit).map(({ rank, name, stars }) => ({ rank, name, stars })),
      own: own && { rank: own.rank, name: own.name, stars: own.stars } }
  }

  private async readProfile(db: Query, wallet: string, lock = false) {
    const { rows } = await db.query<PlayerRow>('SELECT * FROM backfire_players WHERE wallet = $1' + (lock ? ' FOR UPDATE' : ''), [wallet])
    if (!rows[0]) throw new Error('Player profile does not exist')
    return profile(rows[0])
  }
}
