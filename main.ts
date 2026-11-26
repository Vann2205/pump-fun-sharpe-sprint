// Pump.fun Sharpe Sprint entry: calm dip-scalper (see strategy.ts).
// The grader runs `node /bot/main.ts`; Node strips the types, no build, no install.

import { runBot } from './vendor/makefun-bot.ts';
import { createStrategy, DEFAULT_PARAMS } from './strategy.ts';

await runBot(createStrategy(DEFAULT_PARAMS));
