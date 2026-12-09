// Local dry run of the price-drop alert worker: `npm run alerts:dry-run`. Test data in a throwaway
// local Postgres (PGlite) and a fake email provider: nothing connects to Supabase or sends email.
// For one real test email, use `npm run alerts:send-test` instead.
import { renter, setup } from '../supabase/tests/alertFixture.ts';

if (process.argv.length > 2) {
  console.error('The dry run takes no arguments and never sends email. For one real test email, see npm run alerts:send-test.');
  process.exit(2);
}

const t = await setup();
// "Email me if the rent per bed drops below $650" ($667 per bed today), then the owner lowers the
// rent to $1,900 ($633 per bed).
await t.saveAlert(renter, 'per_bed', 650);
await t.editListing({ price: 1900 });

const first = await t.run();
const second = await t.run();
console.log(`First run: ${first.prepared} recorded, ${first.accepted.length} accepted. Second run: ${second.prepared} recorded, ${second.accepted.length} accepted (no duplicate).\n`);
for (const email of first.accepted) {
  console.log(`From:    ${email.from}\nTo:      ${email.to}\nSubject: ${email.subject}\n\n${email.text}\n`);
  console.log('Captured change:', JSON.stringify(email.change), '\nListing link:', email.listingUrl);
}
const [delivery] = await t.deliveries();
console.log('Delivery record:', JSON.stringify({ status: delivery.status, attempts: delivery.attempts, idempotency_key: delivery.idempotency_key, provider_message_id: delivery.provider_message_id }));
await t.db.close();
