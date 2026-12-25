import fs from 'fs';
import type { GameSettings } from 'src/managers/config_manager.js';

const GAMES_PATH = 'config/games/';
/** Games that we don't have a news source for. */
const GAMES_WITHOUT_SOURCE = ['minecraft'];

const games = fs
  .readdirSync(GAMES_PATH)
  .map((file) => JSON.parse(fs.readFileSync(GAMES_PATH + file, 'utf8')) as GameSettings)
  .filter((game) => !GAMES_WITHOUT_SOURCE.includes(game.name));

describe('Game configs', () => {
  // A Steam provider without feeds never requests any news
  test.each(games.map((game) => [game.name, game]))('%s has a news source', (_name, game) => {
    const { steam, rss } = game.providers;

    expect((steam?.feeds?.length ?? 0) + (rss?.length ?? 0)).toBeGreaterThan(0);
  });
});
