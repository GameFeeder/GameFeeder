import { DiscordAPIError, RESTJSONErrorCodes } from 'discord.js';
import DiscordBot from 'src/bots/discord.js';
import DataManager, { type SubscriberData } from 'src/managers/data_manager.js';

/** The answer of the Discord API when looking up a channel. */
type Lookup = 'dm' | 'outage' | RESTJSONErrorCodes;

describe('Discord subscriptions of channels missing from the cache', () => {
  let bot: DiscordBot;
  let data: SubscriberData;

  function mockLookups(lookups: Record<string, Lookup>): void {
    // The REST client is the outermost layer, so the caching of discord.js is tested as well
    jest.spyOn(bot['bot'].rest, 'get').mockImplementation(async (route) => {
      const id = route.replace('/channels/', '');
      const lookup = lookups[id];
      if (lookup === 'dm') {
        return { id, type: 1, recipients: [] };
      }
      if (lookup === 'outage') {
        throw new Error('503 Service Unavailable');
      }
      throw new DiscordAPIError({ code: lookup, message: '' }, lookup, 403, 'GET', route, {});
    });
  }

  function subscribedIds(): string[] {
    return data.discord.map((sub) => sub.id);
  }

  beforeEach(() => {
    bot = new DiscordBot('mock-token', true);
    jest.spyOn(bot, 'getUser').mockReturnValue({ id: '42' } as ReturnType<DiscordBot['getUser']>);
    data = { discord: [{ id: '1', gameSubs: [] }], telegram: [] };
    jest.spyOn(DataManager, 'getSubscriberData').mockImplementation(() => structuredClone(data));
    jest.spyOn(DataManager, 'setSubscriberData').mockImplementation((newData) => {
      data = newData;
    });
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  test('are kept for a DM channel, which can be written to', async () => {
    mockLookups({ 1: 'dm' });
    const channel = bot.getChannelByID('1');

    const permissions = await bot.getUserPermissions(bot.getUser(), channel);

    expect(permissions?.canWrite).toBe(true);
    expect(bot.canEmbed(bot.getUser(), channel)).toBe(true);
  });

  test('are kept when Discord cannot be reached', async () => {
    mockLookups({ 1: 'outage' });

    expect(await bot.sendMessage(bot.getChannelByID('1'), 'Hi')).toBe(false);
    expect(subscribedIds()).toEqual(['1']);
  });

  test('are removed when the bot has no access anymore', async () => {
    mockLookups({ 1: RESTJSONErrorCodes.MissingAccess });

    expect(await bot.sendMessage(bot.getChannelByID('1'), 'Hi')).toBe(false);
    expect(subscribedIds()).toEqual([]);
  });

  test('are only removed for the affected channels when leaving a guild', async () => {
    data.discord = ['1', '2', '3', '4'].map((id) => ({ id, gameSubs: [] }));
    mockLookups({
      1: 'dm',
      2: RESTJSONErrorCodes.MissingAccess,
      3: 'outage',
      4: RESTJSONErrorCodes.UnknownChannel,
    });

    await bot['onGuildRemoved']('guild');

    expect(subscribedIds()).toEqual(['1', '3']);
  });
});
