// One-time scoped alert email test; usage and settings are described in supabase/jobs/priceAlertSendTest.ts.
import { createResendProvider } from '../supabase/jobs/emailProvider.ts';
import { connectPostgres, runSendTest } from '../supabase/jobs/priceAlertSendTest.ts';

process.exitCode = await runSendTest({
  args: process.argv.slice(2),
  env: process.env,
  connect: connectPostgres,
  createProvider: createResendProvider,
  log: line => console.log(line),
});
