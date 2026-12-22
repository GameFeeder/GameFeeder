import TelegramBot from 'src/bots/telegram.js';
import Channel from 'src/channel.js';
import Game from 'src/game.js';
import DataManager, { type SubscriberData } from 'src/managers/data_manager.js';
import { TelegramError } from 'telegraf';

describe('Telegram bot', () => {
  let bot: TelegramBot;
  let data: SubscriberData;
  let attempts: number;

  /** Makes the attempts to send a message fail with the given errors, before succeeding. */
  function failWith(...errors: Error[]): void {
    // @ts-expect-error The returned message is not used
    bot['bot'].telegram.sendMessage = () => {
      const error = errors[attempts];
      attempts += 1;
      return error ? Promise.reject(error) : Promise.resolve({});
    };
  }

  beforeEach(() => {
    bot = new TelegramBot('/', 'mock-token', true);
    attempts = 0;
    data = { discord: [], telegram: [{ id: '1', gameSubs: ['dota'] }] };
    jest.spyOn(DataManager, 'getSubscriberData').mockImplementation(() => structuredClone(data));
    jest.spyOn(DataManager, 'setSubscriberData').mockImplementation((newData) => {
      data = newData;
    });
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('sending messages', () => {
    test('retries after a connection problem', async () => {
      failWith(new Error('ECONNRESET'));

      expect(await bot.sendMessage(new Channel('1', bot), 'Hi')).toBe(true);
      expect(attempts).toBe(2);
    });

    test('waits as long as Telegram asks for', async () => {
      failWith(
        new TelegramError({
          error_code: 429,
          description: 'Too Many Requests',
          parameters: { retry_after: 2 },
        }),
      );
      const start = Date.now();

      expect(await bot.sendMessage(new Channel('1', bot), 'Hi')).toBe(true);
      expect(attempts).toBe(2);
      // Timers may fire slightly early
      expect(Date.now() - start).toBeGreaterThanOrEqual(1950);
    });

    test('does not retry a message that Telegram rejected', async () => {
      failWith(new TelegramError({ error_code: 400, description: "can't parse entities" }));

      expect(await bot.sendMessage(new Channel('1', bot), 'Hi')).toBe(false);
      expect(attempts).toBe(1);
      expect(data.telegram[0].disabled).toBeUndefined();
    });

    test('disables a channel that blocked the bot', async () => {
      failWith(new TelegramError({ error_code: 403, description: 'bot was blocked by the user' }));

      expect(await bot.sendMessage(new Channel('1', bot), 'Hi')).toBe(false);
      expect(attempts).toBe(1);
      expect(data.telegram[0].disabled).toBe(true);
    });

    test('gives up after the maximum number of retries', async () => {
      const error = new TelegramError({
        error_code: 429,
        description: 'Too Many Requests',
        parameters: { retry_after: 0.01 },
      });
      failWith(...Array(20).fill(error));

      expect(await bot.sendMessage(new Channel('1', bot), 'Hi')).toBe(false);
      expect(attempts).toBe(6);
    }, 30_000);
  });

  test('keeps no data after the last unsubscription, even with an old custom prefix', () => {
    data.telegram = [{ id: '1', gameSubs: ['dota'], prefix: '!' }];
    const dota = new Game('dota', ['dota'], 'Dota 2', '', '', {}, []);

    expect(bot.removeSubscriber(new Channel('1', bot), dota)).toBe(true);
    expect(data.telegram).toEqual([]);
  });

  describe('statistics', () => {
    const dota = new Game('dota', ['dota'], 'Dota 2', '', '', {}, []);
    const rust = new Game('rust', ['rust'], 'Rust', '', '', {}, []);

    beforeEach(() => {
      jest.spyOn(Game, 'getGames').mockReturnValue([dota, rust]);
      jest.spyOn(bot, 'getChannelUserCount').mockResolvedValue(10);
      data.telegram = [
        { id: '1', gameSubs: ['dota'] },
        { id: '2', gameSubs: ['rust'] },
        { id: '3', gameSubs: ['dota', 'rust'] },
      ];
    });

    test('count only the channels subscribed to the game', async () => {
      expect(bot.getChannelCount(dota)).toBe(2);
      expect(await bot.getUserCount(dota)).toBe(20);
    });

    test('count all channels without a game', async () => {
      expect(bot.getChannelCount()).toBe(3);
      expect(await bot.getUserCount()).toBe(30);
    });
  });
});
