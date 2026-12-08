import { startBot } from './bot.js';

startBot(process.env.TELEGRAM_BOT_TOKEN!).catch((err) => {
  console.error('bot failed to start', err);
  process.exit(1);
});