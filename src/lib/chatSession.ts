import type { Listing } from '../types';
import { alertSaveErrorText } from './alertStore';
import { findEmail } from './auth';
import type { EmailLinkResult } from './auth';
import { ALERT_DRAFT_DISCARDED, ALERT_DRAFT_EXPIRED, alertLinkSentText, bindAlertDraft, browserSessionStorage, browserStorage, claimAlertDraft, clearAlertDraft, recoverAlertAfterSignIn, saveAlertDraft } from './priceAlerts';
import type { AlertAccount, AlertPreview, DraftClaim, ListingsStatus } from './priceAlerts';
import { afterNavigation, replyToRenter } from './searchChat';
import type { ChatReply, ChatState } from './searchChat';
import { EdgeRequestError } from './edge';
import { BASIC_SEARCH_NOTE, withBasicSearchFallback } from './rentalSearchApi';
import type { BasicSearchState } from './rentalSearchApi';
import type { HelpContext } from './chatKnowledge';
import type { SearchInterpreter } from './searchInterpreter';

/**
 * One browser's Ask RentCheck conversation, kept outside React so it survives opening a listing and
 * coming back. The conversation belongs to the account that had it: signing in keeps it (same renter),
 * but signing out or switching accounts wipes it, with its alert previews and save state, and anything
 * still in flight from before (a late reply or a late save) is dropped instead of reaching the next account.
 * An alert waiting for sign-in is only finished once the account that signed in is shown to be the one
 * the sign-in link was sent to, or the one that came back from Google in this tab (see claimAlertDraft).
 * A guest can type their email at that step: the session asks the host to email a sign-in link
 * (`requestEmailLink`) and ties the waiting draft to that address.
 */
export type ChatMessage = { id: number; role: 'user' | 'assistant'; text: string; reply?: ChatReply };
export type AlertSaveState = { status: 'idle' | 'saving' | 'saved' | 'error'; error?: string };
export interface ChatView {
  messages: ChatMessage[];
  busy: boolean;
  saves: Record<number, AlertSaveState>;
  /** Changes whenever the conversation is wiped, so the view can drop anything typed but not sent. */
  generation: number;
}
type DraftStorage = Parameters<typeof clearAlertDraft>[0];
export interface ChatContext {
  listings: Listing[];
  listingsStatus?: ListingsStatus;
  /** The signed-in account's ID, or null when signed out. Decides whose conversation this is. */
  accountId: string | null;
  account: AlertAccount | null;
  interpret: SearchInterpreter;
  /** Saves an alert. Without it (demo mode), alerts stay previews. */
  onSaveAlert?: (preview: AlertPreview) => Promise<unknown>;
  storage?: DraftStorage;
  /** This tab's sessionStorage (Google sign-in). Defaults to the browser's. */
  sessionStorage?: DraftStorage;
  /**
   * Emails a sign-in link that creates the account if needed. Without it (demo mode), an email typed
   * at the alert's sign-in step isn't acted on.
   */
  requestEmailLink?: (email: string) => Promise<EmailLinkResult>;
  /** The listing open on the page, if any, for questions like "is it furnished?". */
  pageListingId?: string | null;
  /** What's switched on here, so answers about RentCheck don't promise more. Defaults to nothing. */
  features?: Partial<Pick<HelpContext, 'demo' | 'alertEmails' | 'aiSearch' | 'tourUploads'>>;
}

export class ChatSession {
  private view: ChatView = { messages: [], busy: false, saves: {}, generation: 0 };
  private state: ChatState = {};
  private nextId = 1;
  private owner: string | null;
  private savingNow = new Set<number>();
  private listeners = new Set<() => void>();
  private context: ChatContext;
  /** Whether the waiting alert draft is this account's: checked once per account, asynchronously. */
  private claim: DraftClaim | null = null;
  private claiming: Promise<void> | null = null;
  private claimingFor: string | null = null;
  private claimVersion = 0;
  /** When Gemini last failed: basic search covers this conversation until `until`. Wiped with the conversation. */
  private basic: BasicSearchState = { until: 0, used: false };
  /** A message arrived that the renter should see even if the bubble was never opened (an expired alert). */
  private attention = false;
  /** The listing open on the page when the conversation last looked, to notice the renter moving to another page. */
  private page: string | null;

  constructor(context: ChatContext) {
    this.context = context;
    this.owner = context.accountId;
    this.page = context.pageListingId ?? null;
    this.checkDraft(); // a page opened by the sign-in link may start out signed in
  }

  getView = (): ChatView => this.view;
  /** Changes when a draft check finishes, so the view can try to recover the alert again. */
  getClaimVersion = (): number => this.claimVersion;
  /** Whether the bubble should open to show a message the renter hasn't seen. */
  needsAttention = (): boolean => this.attention;
  /** Resolves once the current account's draft check (if any) has finished. */
  draftChecked = (): Promise<void> => this.claiming ?? Promise.resolve();
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  private set(view: Partial<ChatView>) { this.view = { ...this.view, ...view }; this.listeners.forEach(listener => listener()); }
  private add(message: Omit<ChatMessage, 'id'>) { this.set({ messages: [...this.view.messages, { ...message, id: this.nextId++ }] }); }
  private get storage() { return this.context.storage === undefined ? browserStorage() : this.context.storage; }
  private get session() { return this.context.sessionStorage === undefined ? browserSessionStorage() : this.context.sessionStorage; }
  private get savingEnabled() { return Boolean(this.context.onSaveAlert); }

  /**
   * New listings, account or callbacks. Returns 'reset' when the conversation was wiped because the
   * renter signed out or another account signed in.
   */
  update(context: ChatContext): 'kept' | 'reset' {
    const previous = this.owner;
    this.context = context;
    // Moving to another page: the place discussed on the old one, and an alert question about it, don't follow.
    const page = context.pageListingId ?? null;
    if (page !== this.page) { this.state = afterNavigation(this.state, this.page, page); this.page = page; }
    if (context.accountId !== previous) {
      this.owner = context.accountId;
      this.claim = null;
      if (previous !== null) {
        // Signed out or switched accounts. Nothing of the last account's conversation is kept, including a
        // stored alert draft, and the new generation makes anything still in flight from before a no-op.
        this.state = {};
        this.basic = { until: 0, used: false };
        this.savingNow.clear();
        clearAlertDraft(this.storage);
        this.set({ messages: [], busy: false, saves: {}, generation: this.view.generation + 1 });
        this.checkDraft();
        return 'reset';
      }
      // Signed in: the conversation carries on, but an alert waiting for sign-in waits for the check.
    }
    this.checkDraft();
    return 'kept';
  }

  /** Once per verified account: is the alert draft waiting in this browser this account's? */
  private checkDraft() {
    const { accountId, account } = this.context;
    if (!accountId || !account?.emailVerified || !account.email || this.claim?.ownerId === accountId || this.claimingFor === accountId) return;
    const generation = this.view.generation;
    this.claimingFor = accountId;
    this.claiming = claimAlertDraft(this.storage, { id: accountId, email: account.email }, undefined, this.session).then(verdict => {
      if (this.claimingFor !== accountId) return;
      this.claimingFor = null;
      if (this.owner !== accountId || generation !== this.view.generation) return; // signed out or switched meanwhile
      this.claim = { ownerId: accountId, mine: verdict === 'mine' };
      if (verdict === 'expired') {
        // This renter's alert, but they signed in after the hour it's kept: nothing is set.
        if (this.state.alert?.asked === 'signIn') this.state = { ...this.state, alert: undefined };
        this.add({ role: 'assistant', text: ALERT_DRAFT_EXPIRED });
        this.attention = true;
      } else if (!this.claim.mine && this.state.alert?.asked === 'signIn') {
        // Started for someone else (or can't be tied to this sign-in): don't finish it for this account.
        this.state = { ...this.state, alert: undefined };
        this.add({ role: 'assistant', text: ALERT_DRAFT_DISCARDED });
      }
      this.claimVersion += 1;
      this.listeners.forEach(listener => listener());
    }, () => { if (this.claimingFor === accountId) this.claimingFor = null; });
  }

  /** Finishes an alert that was waiting for a verified email. True when it added a message. */
  recover(): boolean {
    const { listings, account, listingsStatus = 'ready' } = this.context;
    const claim = this.claim?.ownerId === this.context.accountId ? this.claim : null;
    const turn = recoverAlertAfterSignIn(this.state.alert, this.storage, { listings, account, savingEnabled: this.savingEnabled, emailDelivery: Boolean(this.context.features?.alertEmails) }, listingsStatus, claim);
    if (!turn) return false;
    this.state = { ...this.state, alert: turn.alert };
    this.add({ role: 'assistant', text: turn.reply.text, reply: turn.reply });
    return true;
  }

  async send(text: string) {
    const message = text.trim();
    if (!message || this.view.busy) return;
    const generation = this.view.generation;
    const { listings, account } = this.context;
    const basic = this.basic;
    basic.used = false;
    const interpret = withBasicSearchFallback(this.context.interpret, basic);
    this.add({ role: 'user', text: message });
    this.set({ busy: true });
    // A guest typing their email where the alert asks for it: email a sign-in link to that address.
    const email = this.state.alert?.asked === 'signIn' && !this.context.accountId && this.context.requestEmailLink ? findEmail(message) : null;
    if (email) return this.sendAlertLink(email, generation);
    try {
      const { accountId, features = {} } = this.context;
      const help: HelpContext = {
        signedIn: Boolean(accountId), email: account?.email ?? null, demo: Boolean(features.demo),
        alertEmails: Boolean(features.alertEmails), aiSearch: Boolean(features.aiSearch && accountId), tourUploads: Boolean(features.tourUploads),
      };
      const turn = await replyToRenter(this.state, message, { listings, interpret, account, savingEnabled: this.savingEnabled, help, pageListingId: this.context.pageListingId ?? undefined, accountId });
      if (generation !== this.view.generation) return; // the conversation was wiped while waiting
      // Keep a consented draft waiting for sign-in in this browser; drop it once the alert moves on.
      if (!saveAlertDraft(this.storage, turn.state.alert) && this.state.alert?.asked === 'signIn') clearAlertDraft(this.storage);
      this.state = turn.state;
      if (basic.used) this.add({ role: 'assistant', text: BASIC_SEARCH_NOTE });
      this.add({ role: 'assistant', text: turn.reply.text, reply: turn.reply });
    } catch (error) {
      const text = error instanceof EdgeRequestError ? error.message : 'Gemini is unavailable right now. Try again in a moment.';
      if (generation === this.view.generation) this.add({ role: 'assistant', text });
    } finally {
      if (generation === this.view.generation) this.set({ busy: false });
    }
  }

  /**
   * Emails a sign-in link for the alert waiting at the sign-in step and ties its stored draft to that
   * address. A corrected address replaces the first: the draft is written again from this conversation
   * and tied to the new address only, so a link to the old one no longer brings it back.
   */
  private async sendAlertLink(email: string, generation: number) {
    const alert = this.state.alert;
    try {
      clearAlertDraft(this.storage);
      if (!saveAlertDraft(this.storage, alert)) throw new Error('no draft');
      const result = await this.context.requestEmailLink!(email);
      if (generation !== this.view.generation) return;
      if (result.status === 'sent') {
        await bindAlertDraft(this.storage, result.email);
        if (generation !== this.view.generation) return;
        this.add({ role: 'assistant', text: alertLinkSentText(result.email) });
      } else {
        // The draft stays tied to no one, so no link can bring it back; the renter can try again.
        const reason = result.status === 'error' ? result.message : 'I couldn’t send a link to that address.';
        this.add({ role: 'assistant', text: `${reason} Type your email again, or sign in with Google.` });
      }
    } catch {
      if (generation === this.view.generation) this.add({ role: 'assistant', text: 'Sorry, I couldn’t send the link just now. Please try again.' });
    } finally {
      if (generation === this.view.generation) this.set({ busy: false });
    }
  }

  /**
   * Saves the alert on one of this conversation's preview cards. Only a saveable card made for the
   * account that's signed in now can be saved, one save at a time; a retry repeats the same save.
   */
  async save(messageId: number) {
    const { onSaveAlert, account } = this.context;
    const reply = this.view.messages.find(message => message.id === messageId)?.reply;
    if (!onSaveAlert || reply?.kind !== 'alert-preview' || this.savingNow.has(messageId)) return;
    const { preview } = reply;
    if (preview.saving !== 'saveable' || !preview.email || !account?.emailVerified || account.email !== preview.email) return;
    const generation = this.view.generation;
    this.savingNow.add(messageId);
    const record = (state: AlertSaveState) => {
      if (generation === this.view.generation) this.set({ saves: { ...this.view.saves, [messageId]: state } });
    };
    record({ status: 'saving' });
    try {
      await onSaveAlert(preview);
      record({ status: 'saved' });
    } catch (error) {
      record({ status: 'error', error: alertSaveErrorText(error) });
    } finally {
      if (generation === this.view.generation) this.savingNow.delete(messageId);
    }
  }
}
