// Local synthetic policy only. No public cleanup API, Cron Trigger or object binding.
import {exportState} from '../../workers/core/export-state.mjs';

export default {
  async scheduled(event, env) {
    if (event.cron !== '* * * * *' || !Number.isSafeInteger(event.scheduledTime)) throw Error('unexpected tick');
    // Allow a recovery interval after lease expiry. Keep the batch deliberately
    // small so a restart between pages and repeat delivery are observable.
    const cutoff = Math.floor(event.scheduledTime / 1000) - 60;
    await exportState(env.DB).abandonExpired('fixture-owner',cutoff,1);
  },
};
