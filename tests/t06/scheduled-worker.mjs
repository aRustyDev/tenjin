// Local event fixture. No deployed Cron or production Workflow binding.
import {scheduledRecovery} from '../../workers/export/scheduled-recovery.mjs';
export default {
  async scheduled(event, env) {
    if (event.cron !== '* * * * *' || !Number.isSafeInteger(event.scheduledTime)) throw Error('unexpected scheduled event');
    return scheduledRecovery({state:env.state, principal:env.principal,
      now:Math.floor(event.scheduledTime/1000), limit:env.limit, start:env.start});
  },
};
