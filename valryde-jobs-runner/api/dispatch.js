import { handleSchedule } from '@vercel/schedules';
import { dispatchRegisteredTask } from '../dispatch.mjs';

export const POST = handleSchedule(async ({ name }) => {
  await dispatchRegisteredTask(name);
  console.info('registered_job_completed', { name });
});
