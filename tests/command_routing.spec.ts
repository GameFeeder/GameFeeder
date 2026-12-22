import type { BotMessage } from 'src/bots/bot.js';
import DiscordBot from 'src/bots/discord.js';
import Channel from 'src/channel.js';
import commands from 'src/commands/commands.js';
import renderPlain from 'src/markup/renderers/plain.js';
import Message from 'src/message.js';
import User, { UserRole } from 'src/user.js';
import MockBot from './mockClasses/mockBot.js';

describe('Commands', () => {
  let bot: MockBot;
  let channel: Channel;
  let replies: string[];

  beforeEach(() => {
    bot = new MockBot();
    bot.prefix = '/';
    bot.getUserRole = () => Promise.resolve(UserRole.OWNER);
    replies = [];
    bot.sendMessage = (_channel: Channel, message: BotMessage) => {
      replies.push(typeof message === 'string' ? message : renderPlain(message as never));
      return Promise.resolve(true);
    };
    channel = new Channel('1', bot);
  });

  /** Runs a chat message the way the Telegram bot does. */
  async function send(content: string): Promise<string> {
    const message = new Message(new User(bot, '1'), channel, content, new Date());
    const match = commands.test(message);
    if (match) {
      await commands.execute(message, match);
    }
    return replies.join('\n');
  }

  describe('notifyAll', () => {
    test.each([
      'See the site for more info',
      'New options are here',
      'Check your config',
    ])("is not mistaken for another command by the message '%s'", async (text) => {
      expect(await send(`/notifyAll ${text}`)).toBe(`Notifying all subs with:\n\n"${text}"`);
    });
  });

  test.each(['about', 'info'])("'%s' shows the about text", async (name) => {
    expect(await send(`/${name}`)).toContain('A notification bot for several games');
  });

  test.each(['settings', 'options', 'config'])("'%s' shows the settings", async (name) => {
    expect(await send(`/${name}`)).toContain('to change the games you are subscribed to');
  });

  describe('roll', () => {
    test.each([
      ['/roll 2 d20', 'Rolling 2 d20:'],
      ['/r d6', 'Rolling 1 d6:'],
      ['/r2d6 +3', 'Rolling 2 d6 with a modifier of 3:'],
      ['/rd6', 'Rolling 1 d6:'],
      ['/roll 100 d6', 'Rolling 100 d6:'],
    ])("'%s' rolls the dice", async (content, expected) => {
      expect(await send(content)).toContain(expected);
    });

    test.each([
      '/roll 101 d6',
      '/roll 999999999 d6',
      '/roll d1000001',
    ])("'%s' is rejected as too much", async (content) => {
      expect(await send(content)).toContain("That's too much to roll!");
    });

    test('does not react to other words starting with an r', async () => {
      expect(await send('/restart')).toContain("I don't know a command named 'restart'");
    });

    test('works with the arguments of a Discord slash command', async () => {
      const roll = commands.commands.find((cmd) => cmd.name === 'roll');
      const group = DiscordBot.toCommandGroupArgs('2 d20');
      const match = { groups: { group } } as unknown as RegExpMatchArray;

      await roll?.execute(new Message(new User(bot, '1'), channel, '2 d20', new Date()), match);

      expect(replies[0]).toContain('Rolling 2 d20:');
    });
  });
});
