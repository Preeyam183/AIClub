import type { Listing } from '../types';
import { alertSaveErrorText } from './alertStore';
import { ALERT_DRAFT_DISCARDED, browserStorage, claimAlertDraft, clearAlertDraft, recoverAlertAfterSignIn, saveAlertDraft } from './priceAlerts';
import type { AlertAccount, AlertPreview, DraftClaim, ListingsStatus } from './priceAlerts';
import { replyToRenter } from './searchChat';
import type { ChatReply, ChatState } from './searchChat';
import { EdgeRequestError } from './edge';
import type { SearchInterpreter } from './searchInterpreter';

/**
 * One browser's Ask RentCheck conversation, kept outside React so it survives opening a listing and
 * coming back. The conversation belongs to the account that had it: signing in keeps it (same renter),
 * but signing out or switching accounts wipes it, with its alert previews and save state, and anything
 * still in flight from before (a late reply or a late save) is dropped instead of reaching the next account.
 * An alert waiting for sign-in is only finished once the account that signed in is shown to be the one
 * the sign-in link was sent to (see claimAlertDraft).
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

  constructor(context: ChatContext) {
    this.context = context;
    this.owner = context.accountId;
    this.checkDraft(); // a page opened by the sign-in link may start out signed in
  }

  getView = (): ChatView => this.view;
  /** Changes when a draft check finishes, so the view can try to recover the alert again. */
  getClaimVersion = (): number => this.claimVersion;
  /** Resolves once the current account's draft check (if any) has finished. */
  draftChecked = (): Promise<void> => this.claiming ?? Promise.resolve();
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  private set(view: Partial<ChatView>) { this.view = { ...this.view, ...view }; this.listeners.forEach(listener => listener()); }
  private add(message: Omit<ChatMessage, 'id'>) { this.set({ messages: [...this.view.messages, { ...message, id: this.nextId++ }] }); }
  private get storage() { return this.context.storage === undefined ? browserStorage() : this.context.storage; }
  private get savingEnabled() { return Boolean(this.context.onSaveAlert); }

  /**
   * New listings, account or callbacks. Returns 'reset' when the conversation was wiped because the
   * renter signed out or another account signed in.
   */
  update(context: ChatContext): 'kept' | 'reset' {
    const previous = this.owner;
    this.context = context;
    if (context.accountId !== previous) {
      this.owner = context.accountId;
      this.claim = null;
      if (previous !== null) {
        // Signed out or switched accounts. Nothing of the last account's conversation is kept, including a
        // stored alert draft, and the new generation makes anything still in flight from before a no-op.
        this.state = {};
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
    this.claiming = claimAlertDraft(this.storage, { id: accountId, email: account.email }).then(verdict => {
      if (this.claimingFor !== accountId) return;
      this.claimingFor = null;
      if (this.owner !== accountId || generation !== this.view.generation) return; // signed out or switched meanwhile
      this.claim = { ownerId: accountId, mine: verdict === 'mine' };
      if (!this.claim.mine && this.state.alert?.asked === 'signIn') {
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
    const turn = recoverAlertAfterSignIn(this.state.alert, this.storage, { listings, account, savingEnabled: this.savingEnabled }, listingsStatus, claim);
    if (!turn) return false;
    this.state = { ...this.state, alert: turn.alert };
    this.add({ role: 'assistant', text: turn.reply.text, reply: turn.reply });
    return true;
  }

  async send(text: string) {
    const message = text.trim();
    if (!message || this.view.busy) return;
    const generation = this.view.generation;
    const { listings, interpret, account } = this.context;
    this.add({ role: 'user', text: message });
    this.set({ busy: true });
    try {
      const turn = await replyToRenter(this.state, message, { listings, interpret, account, savingEnabled: this.savingEnabled });
      if (generation !== this.view.generation) return; // the conversation was wiped while waiting
      // Keep a consented draft waiting for sign-in in this browser; drop it once the alert moves on.
      if (!saveAlertDraft(this.storage, turn.state.alert) && this.state.alert?.asked === 'signIn') clearAlertDraft(this.storage);
      this.state = turn.state;
      this.add({ role: 'assistant', text: turn.reply.text, reply: turn.reply });
    } catch (error) {
      const text = error instanceof EdgeRequestError ? error.message : 'Gemini is unavailable right now. Try again in a moment.';
      if (generation === this.view.generation) this.add({ role: 'assistant', text });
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
