import data from '../data/contacts.json';
import type { ImportedListing } from './catalog';
import { importedTitle, sourceLink } from './catalog';

export type Contact = { manager: string; phone?: string; email?: string; website?: string; office?: string; hours?: string };
const book = data as unknown as Record<string, Contact>;

/** The landlord or leasing office for an imported listing: its complex first, then its source. */
export function contactFor(row: ImportedListing): Contact | null {
  return (row.complex_name && book[`complex:${row.complex_name}`]) || book[`source:${row.source_name}`] || null;
}

export function inquiryText(row: ImportedListing, name?: string | null) {
  const place = row.address || importedTitle(row);
  const rent = row.price_monthly ? `$${row.price_monthly.toLocaleString('en-US')}${row.price_basis === 'per_room' ? ' per room' : ''} a month` : 'the listed rent';
  return {
    subject: `Question about ${place}`,
    body: `Hi,\n\nI saw ${place}${row.bedrooms != null ? ` (${row.bedrooms === 0 ? 'studio' : `${row.bedrooms} bedroom`})` : ''} listed at ${rent} and I'm interested. Is it still available, and could I schedule a viewing?\n\nListing: ${sourceLink(row.source_url) ?? ''}\n\nThanks${name ? `,\n${name}` : ''}`,
  };
}
