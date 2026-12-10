import { useState } from 'react';
import { Building2, Check, Clock, Copy, ExternalLink, Globe, Lock, Mail, MapPin, Phone } from 'lucide-react';
import { useApp } from '../context/AppContext';
import { contactFor, inquiryText } from '../lib/contacts';
import { sourceLink } from '../lib/catalog';
import type { ImportedListing } from '../lib/catalog';

/** Landlord / leasing office contact for an imported listing. Signed-in renters see the details. */
export function ContactPanel({ listing }: { listing: ImportedListing }) {
  const { user, setAuthOpen } = useApp();
  const [copied, setCopied] = useState(false);
  const contact = contactFor(listing);
  const url = sourceLink(listing.source_url);
  const message = inquiryText(listing, user?.email?.split('@')[0]);
  const mail = contact?.email ? `mailto:${contact.email}?subject=${encodeURIComponent(message.subject)}&body=${encodeURIComponent(message.body)}` : null;

  if (!user) return <section className="panel contact-panel locked">
    <header><h2><Building2 size={18} /> Contact the landlord</h2></header>
    <p className="muted">{contact ? `Phone, email and office details for ${contact.manager} are` : 'The landlord’s contact options are'} available once you log in.</p>
    <button className="button blue" onClick={() => setAuthOpen(true)}><Lock size={15} />Log in to see contact details</button>
  </section>;

  return <section className="panel contact-panel">
    <header><h2><Building2 size={18} /> Contact the landlord</h2><span className="muted-small">Public business contact</span></header>
    {contact ? <ul className="contact-lines">
      <li><Building2 size={16} /><strong>{contact.manager}</strong></li>
      {contact.phone && <li><Phone size={16} /><a href={`tel:${contact.phone.replace(/[^\d+]/g, '')}`}>{contact.phone}</a></li>}
      {contact.email && <li><Mail size={16} /><a href={mail!}>{contact.email}</a></li>}
      {contact.website && <li><Globe size={16} /><a href={contact.website} target="_blank" rel="noopener noreferrer">Leasing website <ExternalLink size={12} /></a></li>}
      {contact.office && <li><MapPin size={16} />{contact.office}</li>}
      {contact.hours && <li><Clock size={16} />{contact.hours}</li>}
    </ul> : <p className="muted">{listing.source_name} handles inquiries for this listing. Use the contact form or phone number on the original listing.</p>}
    <div className="contact-actions">
      {mail && <a className="button blue" href={mail}><Mail size={15} />Email about this place</a>}
      {contact?.phone && <a className="button outline" href={`tel:${contact.phone.replace(/[^\d+]/g, '')}`}><Phone size={15} />Call</a>}
      {url && <a className="button outline" href={url} target="_blank" rel="noopener noreferrer">{contact ? 'Original listing' : 'Contact on original listing'} <ExternalLink size={14} /></a>}
    </div>
    <details className="contact-template"><summary>Message to send</summary>
      <pre>{message.body}</pre>
      <button className="button outline small" onClick={() => { void navigator.clipboard?.writeText(`${message.subject}\n\n${message.body}`); setCopied(true); setTimeout(() => setCopied(false), 2000); }}>{copied ? <Check size={14} /> : <Copy size={14} />}{copied ? 'Copied' : 'Copy message'}</button>
    </details>
    <p className="fine-print">Never send a deposit before you’ve seen the place in person and signed a lease.</p>
  </section>;
}
