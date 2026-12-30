// A Stripe stand-in: the calls the board makes, on localhost, counting every charge.
// Like Stripe, it charges any account it is handed: the limit and payee are the board's to enforce.
import { createServer, type Server } from 'node:http';

export type Intent = { id: string; account: string; amount: number; status: string; metadata: Record<string, string>; application: string | null; created?: number;
  /** Cents returned by refunds. A refunded payment stays `succeeded`, as on Stripe. */
  refunded?: number };
export type Fault = { status: number; json?: unknown } | 'drop' | null | undefined | void;
/** Stripe's clock: seconds since the epoch, as a payment intent's created field is stamped. */
const nowSeconds = (): number => Math.floor(Date.now() / 1000);

export class StripeStandin {
  accounts = new Map<string, { charges_enabled: boolean; revoked?: boolean; details_submitted?: boolean; requirements?: { currently_due: string[] } }>();
  intents: Intent[] = [];
  disputes: { id: string; account: string; payment_intent: string; amount: number; status: string }[] = [];
  /** A refund on the solver's account, whole by default. */
  refund(id: string, cents?: number): void {
    const intent = this.intents.find(one => one.id === id)!;
    intent.refunded = Math.min(intent.amount, (intent.refunded ?? 0) + (cents ?? intent.amount));
  }
  /** Opens a dispute on a payment; setting its `status` closes it. */
  dispute(id: string, cents?: number): { status: string } {
    const intent = this.intents.find(one => one.id === id)!;
    const dispute = { id: `dp_${this.next++}`, account: intent.account, payment_intent: id, amount: cents ?? intent.amount, status: 'needs_response' };
    this.disputes.push(dispute);
    return dispute;
  }
  /** The most a search answers in one page (tests lower it to force several pages). */
  maxPage = 100;
  /** Whether a search lists every attempt (the sandbox script's check) or only the succeeded ones (the board's own look). */
  listAll = false;
  calls: string[] = [];
  /** Every request as sent: its method, path, Stripe-Version header (null when missing) and form. Refused ones are kept too. */
  sent: { method: string; path: string; version: string | null; form: URLSearchParams }[] = [];
  /** The next payment is made, and its answer never reaches the board. */
  loseAnswer = false;
  /** What the next charge does. */
  /** The payment method a finished card page saves. */
  savedCard = 'pm_saved';
  card: 'ok' | 'declined' | 'authenticate' | 'refused' | 'busy' | 'limited' = 'ok';
  /** Words Stripe's error carries, for the redaction test. */
  errorText = 'Your card was declined.';
  /** Our own key is refused: every call answers 401, as Stripe does for a wrong key. */
  keyRefused = false;
  /** The account is not there any more: a GET of it answers 404. */
  accountMissing = false;
  /** Our key lacks a permission: 403 with another code, or 403 with no body. */
  forbidden: null | 'other' | 'empty' = null;
  /** A card or customer of ours is missing: the clone and the payment answer 404, which says nothing about the solver. */
  missingOnWrite = false;
  /** A read of one payment intent answers this status instead. */
  intentReadStatus: number | null = null;
  private keys = new Map<string, { sentWith: string; answer: unknown }>();
  private next = 1;
  private server: Server | null = null;
  url = '';
  /**
   * Runs before a call is answered. An answer replaces Stripe's and nothing is done; 'drop' closes the connection; nothing
   * lets the call go on. It may wait, so a test can act while the call is on its way.
   */
  fault: ((method: string, path: string) => Fault | Promise<Fault>) | null = null;

  expireRefused = false;
  /** Runs as an expire arrives, before it is answered: what the owner does on the page at that moment. */
  beforeExpire: ((id: string) => void) | null = null;
  /** A cancel is refused, whatever the payment holds. */
  cancelRefused = false;
  /** Pages for a payment. Paying one is what the owner does on Stripe's page. */
  sessions = new Map<string, { id: string; url: string; account: string; status: string; payment_status: string; payment_intent: string | null; amount_total: number; bounty: string; methods: string | null; adaptive: string | null }>();
  payPage(id: string): Intent {
    const session = this.sessions.get(id)!;
    const intent: Intent = { id: `pi_${this.next++}`, account: session.account, amount: session.amount_total, status: 'succeeded', metadata: { bounty: session.bounty }, application: 'ca_platform', created: nowSeconds() };
    this.intents.push(intent);
    Object.assign(session, { status: 'complete', payment_status: 'paid', payment_intent: intent.id });
    return intent;
  }

  charged = (account?: string): Intent[] => this.intents.filter(intent => intent.status === 'succeeded' && (account === undefined || intent.account === account));

  /** Refuses what Stripe refuses, and what would make this setup cost the platform: Stripe must collect the fees and carry the losses. */
  /** The bodies Stripe was sent for a new account, as parsed (kept also when refused). */
  accountBodies: Record<string, unknown>[] = [];
  private accountV2(body: string, version: unknown): { status: number; json: unknown } {
    const refuse = (message: string) => ({ status: 400, json: { error: { type: 'invalid_request_error', message } } });
    if (typeof version !== 'string' || version === '') return refuse('You did not provide an API version.');
    const asked = JSON.parse(body) as { dashboard?: string; identity?: { country?: string }; configuration?: { merchant?: { capabilities?: { card_payments?: { requested?: boolean } }; mcc?: string } }; defaults?: { responsibilities?: { fees_collector?: string; losses_collector?: string }; profile?: { business_url?: string; product_description?: string } } };
    this.accountBodies.push(asked);
    // BT108: the sign-up page's three answers must come with the create: the card merchant category, the solver's GitHub page, and the description.
    const profile = asked.defaults?.profile;
    if (asked.configuration?.merchant?.mcc !== '7372') return refuse('configuration.merchant.mcc is required: 7372.');
    if (typeof profile?.business_url !== 'string' || !/^https:\/\/github\.com\/[A-Za-z\d-]+$/.test(profile.business_url)) return refuse('defaults.profile.business_url must be the GitHub page of the account.');
    if (profile.product_description !== 'Solves software tasks posted on Omakase Box') return refuse('defaults.profile.product_description is required.');
    if (asked.dashboard !== 'full' || asked.configuration?.merchant?.capabilities?.card_payments?.requested !== true || asked.defaults?.responsibilities?.fees_collector !== 'stripe' || asked.defaults.responsibilities.losses_collector !== 'stripe' || typeof asked.identity?.country !== 'string') return refuse('This setup would not be the one that costs the platform nothing.');
    const id = `acct_standin${this.next++}`;
    this.accounts.set(id, { charges_enabled: false });
    return { status: 200, json: { id } };
  }

  private answer(method: string, path: string, query: URLSearchParams, form: URLSearchParams, account: string | null): { status: number; json: unknown } {
    if (this.keyRefused) return { status: 401, json: { error: { type: 'invalid_request_error', message: 'Invalid API Key provided.' } } };
    if (this.forbidden === 'other') return { status: 403, json: { error: { type: 'invalid_request_error', code: 'permission_denied', message: 'The API key doesn\'t have permissions to perform the request.' } } };
    if (this.forbidden === 'empty') return { status: 403, json: {} };
    if (this.missingOnWrite && method === 'POST' && (path === '/v1/payment_methods' || path === '/v1/payment_intents')) return { status: 404, json: { error: { code: 'resource_missing', message: 'No such resource.' } } };
    const error = (status: number, code: string, extra: object = {}) => ({ status, json: { error: { code, message: this.errorText, ...extra } } });
    // As Stripe answered a new platform in PF18's proof.
    if (method === 'POST' && path === '/v1/accounts') return { status: 400, json: { error: { type: 'invalid_request_error', message: 'Stripe no longer recommends Accounts v1 for new Connect integrations.' } } };
    if (method === 'POST' && path === '/v1/account_links') return { status: 200, json: { url: `https://connect.stripe.test/${form.get('account')}` } };
    if (method === 'POST' && path === '/v1/customers') return { status: 200, json: { id: `cus_${this.next++}` } };
    if (method === 'POST' && path === '/v1/checkout/sessions') {
      const id = `cs_test_${this.next++}`;
      const url = `https://checkout.stripe.test/${id}`;
      // BT108: a setup session belongs to the customer it was made for; the completed session reads back with that customer.
      if (form.get('mode') === 'setup') this.sessionCustomer = String(form.get('customer') ?? '');
      if (form.get('mode') === 'payment') this.sessions.set(id, { id, url, account: account!, status: 'open', payment_status: 'unpaid', payment_intent: null, amount_total: Number(form.get('line_items[0][price_data][unit_amount]')), bounty: form.get('payment_intent_data[metadata][bounty]') ?? '', methods: form.get('allowed_payment_method_types[0]'), adaptive: form.get('adaptive_pricing[enabled]') });
      return { status: 200, json: { id, url } };
    }
    let match = /^\/v1\/checkout\/sessions\/(cs_[\w]+)\/expire$/.exec(path);
    if (match && method === 'POST') {
      if (this.expireRefused) return { status: 400, json: { error: { message: 'Only open sessions can be expired.' } } };
      const session = this.sessions.get(match[1]!);
      this.beforeExpire?.(match[1]!);
      // Stripe never expires a page that was completed.
      if (session?.status === 'complete') return { status: 400, json: { error: { message: 'Only open sessions can be expired.' } } };
      if (session !== undefined) session.status = 'expired';
      return { status: 200, json: session ?? {} };
    }
    match = /^\/v1\/checkout\/sessions\/(cs_[\w]+)$/.exec(path);
    if (match && this.sessions.has(match[1]!)) return { status: 200, json: this.sessions.get(match[1]!) };
    if (match) return { status: 200, json: { id: match[1], customer: this.sessionCustomer, status: 'complete', setup_intent: { payment_method: { id: this.savedCard, card: { brand: 'visa', last4: '4242' } } } } };
    match = /^\/v1\/accounts\/(acct_\w+)$/.exec(path);
    if (match) {
      if (this.accountMissing && method === 'GET') return { status: 404, json: { error: { type: 'invalid_request_error', message: 'No such account.' } } };
      const found = this.accounts.get(match[1]!);
      return found === undefined || found.revoked ? { status: 403, json: { error: { code: 'account_invalid', message: 'Application access may have been revoked.' } } } : { status: 200, json: { id: match[1], charges_enabled: found.charges_enabled, details_submitted: found.details_submitted, requirements: found.requirements } };
    }
    if (method === 'GET' && path === '/v1/payment_intents') {
      // BT108: the plain list (what the sandbox script reads): the connected account's intents created since `created[gte]`, in pages by starting_after.
      const since = Number(query.get('created[gte]') ?? 0);
      const listed = this.intents.filter(intent => intent.account === account && (intent.created ?? 0) >= since);
      const after = query.get('starting_after');
      const start = after === null ? 0 : listed.findIndex(intent => intent.id === after) + 1;
      const size = Math.min(Number(query.get('limit') ?? 100), this.maxPage);
      return { status: 200, json: { object: 'list', data: listed.slice(start, start + size), has_more: start + size < listed.length } };
    }
    match = /^\/v1\/payment_intents\/(?!search$)([\w-]+)$/.exec(path);
    if (method === 'GET' && match) {
      if (this.intentReadStatus !== null) return { status: this.intentReadStatus, json: { error: { type: 'invalid_request_error', message: this.errorText } } };
      const found = this.intents.find(intent => intent.id === match![1] && intent.account === account);
      if (found === undefined) return { status: 404, json: { error: { code: 'resource_missing', message: 'No such payment_intent.' } } };
      const latest = { id: `ch_${found.id}`, amount: found.amount, amount_refunded: found.refunded ?? 0, disputed: this.disputes.some(one => one.payment_intent === found.id) };
      return { status: 200, json: { ...found, ...(query.get('expand[]') === 'latest_charge' ? { latest_charge: latest } : {}) } };
    }
    if (method === 'GET' && path === '/v1/disputes') return { status: 200, json: { object: 'list', data: this.disputes.filter(one => one.account === account && one.payment_intent === query.get('payment_intent')), has_more: false } };
    if (path === '/v1/payment_intents/search') {
      // BT108: every intent for the bounty on the connected account, in pages as Stripe lists them (has_more, next_page).
      const bounty = /metadata\['bounty'\]:'([^']+)'/.exec(query.get('query') ?? '')?.[1];
      const all = this.intents.filter(intent => intent.account === account && intent.metadata['bounty'] === bounty && (this.listAll || intent.status === 'succeeded'));
      const size = Math.min(Number(query.get('limit') ?? 100), this.maxPage);
      const offset = Number(query.get('page') ?? 0);
      const data = all.slice(offset, offset + size);
      const more = offset + size < all.length;
      return { status: 200, json: { data, has_more: more, next_page: more ? String(offset + size) : null } };
    }
    // BT108: the test card that saves but fails when charged (4000 0000 0000 0341, pm_card_chargeCustomerFail): its clone is marked, and a charge on it is declined.
    // The bare test name is not a card on an account: Stripe refuses to copy it, so only the attached card's own id can be charged.
    if (method === 'POST' && path === '/v1/payment_methods') {
      const source = String(form.get('payment_method'));
      if (source === 'pm_card_chargeCustomerFail') return { status: 400, json: { error: { type: 'invalid_request_error', message: 'No such PaymentMethod: pm_card_chargeCustomerFail' } } };
      return { status: 200, json: { id: `pm_clone_${source.startsWith('pm_attached_fail_') ? 'fail_' : ''}${this.next++}` } };
    }
    // Attach answers with the card's own id (as Stripe does), marked when it is the failing test card.
    if (method === 'POST' && /^\/v1\/payment_methods\/[\w]+\/attach$/.test(path)) {
      const source = path.split('/')[3];
      return { status: 200, json: { id: `pm_attached_${source === 'pm_card_chargeCustomerFail' ? 'fail_' : ''}${this.next++}` } };
    }
    if (method === 'POST' && path === '/v1/payment_intents') {
      if (String(form.get('payment_method')).startsWith('pm_clone_fail_')) {
        // Stripe keeps a declined attempt as a payment intent that never succeeded; a provider list shows it.
        this.intents.push({ id: `pi_${this.next++}`, account: account!, amount: Number(form.get('amount')), status: 'requires_payment_method', metadata: { bounty: String(form.get('metadata[bounty]')) }, application: null, created: nowSeconds() });
        return error(402, 'card_declined', { type: 'card_error' });
      }
      if (this.card === 'declined') return error(402, 'card_declined', { type: 'card_error' });
      if (this.card === 'refused') return { status: 400, json: { error: { type: 'invalid_request_error', message: 'Your account cannot currently make charges.' } } };
      if (this.card === 'busy') return error(409, 'idempotency_key_in_use', { type: 'idempotency_error' });
      if (this.card === 'limited') return error(429, 'rate_limit', { type: 'rate_limit_error' });
      const intent: Intent = { id: `pi_${this.next++}`, account: account!, amount: Number(form.get('amount')), status: this.card === 'ok' ? 'succeeded' : 'requires_payment_method', metadata: { bounty: form.get('metadata[bounty]') ?? '' }, application: 'ca_platform', created: nowSeconds() };
      this.intents.push(intent);
      return this.card === 'authenticate' ? error(402, 'authentication_required', { type: 'card_error', payment_intent: { id: intent.id } }) : { status: 200, json: intent };
    }
    // Stripe never cancels a payment that went through.
    match = /^\/v1\/payment_intents\/([\w-]+)\/cancel$/.exec(path);
    if (match && (this.cancelRefused || this.intents.some(intent => intent.id === match![1] && intent.status === 'succeeded'))) return { status: 400, json: { error: { message: 'This PaymentIntent cannot be canceled.' } } };
    if (method === 'POST' && /\/cancel$|\/detach$/.test(path)) return { status: 200, json: {} };
    return { status: 404, json: { error: { message: `no such route ${path}` } } };
  }

  /** Stripe's refusals for the two things the board must no longer send (BT108 STRIPE_VERSION): no version, or the removed parameter. */
  private refusalOf(version: string | null, form: URLSearchParams): { status: number; json: unknown } | null {
    if (version === null || version === '') return { status: 400, json: { error: { type: 'invalid_request_error', message: 'You did not provide an API version.' } } };
    if ([...form.keys()].some(name => name.startsWith('payment_method_types'))) return { status: 400, json: { error: { type: 'invalid_request_error', message: 'The `payment_method_types` parameter is no longer supported when creating a Checkout Session.' } } };
    return null;
  }

  /** The customer the next read session belongs to. */
  sessionCustomer = '';

  async start(): Promise<string> {
    this.server = createServer(async (request, response) => {
      const url = new URL(request.url ?? '/', 'http://localhost');
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(chunk as Buffer);
      const key = request.headers['idempotency-key'];
      const account = typeof request.headers['stripe-account'] === 'string' ? request.headers['stripe-account'] : null;
      this.calls.push(`${request.method} ${url.pathname}${account === null ? '' : ` as ${account}`}`);
      const body = Buffer.concat(chunks).toString();
      const version = typeof request.headers['stripe-version'] === 'string' ? request.headers['stripe-version'] : null;
      this.sent.push({ method: request.method ?? 'GET', path: url.pathname, version, form: new URLSearchParams(body) });
      const fault = await this.fault?.(request.method ?? 'GET', url.pathname);
      if (fault === 'drop') { response.destroy(); return; }
      if (fault !== undefined && fault !== null) { response.writeHead(fault.status, { 'content-type': 'application/json' }).end(JSON.stringify(fault.json ?? {})); return; }
      // As Stripe answers: a call that does not name its version, and a Checkout Session that still asks for payment_method_types, are refused.
      const refused = this.refusalOf(version, new URLSearchParams(body));
      // As Stripe does: the same key with different parameters is refused, never answered with the first call's answer.
      const sentWith = `${request.method} ${url.pathname} ${account ?? ''} ${body}`;
      const first = typeof key === 'string' ? this.keys.get(key) : undefined;
      const reused = first !== undefined && first.sentWith !== sentWith;
      const stored = reused ? { status: 400, json: { error: { type: 'idempotency_error', message: 'Keys for idempotent requests can only be used with the same parameters they were first used with.' } } } : first?.answer;
      const answer = (refused ?? stored ?? (url.pathname === '/v2/core/accounts' ? this.accountV2(body, request.headers['stripe-version']) : this.answer(request.method ?? 'GET', url.pathname, url.searchParams, new URLSearchParams(body), account))) as { status: number; json: unknown };
      if (typeof key === 'string' && refused === null && !reused && answer.status !== 409 && answer.status !== 429) this.keys.set(key, { sentWith, answer });
      if (this.loseAnswer && request.method === 'POST' && url.pathname === '/v1/payment_intents') {
        this.loseAnswer = false;
        response.writeHead(500, { 'content-type': 'application/json' }).end('{}');
        return;
      }
      response.writeHead(answer.status, { 'content-type': 'application/json' }).end(JSON.stringify(answer.json));
    });
    await new Promise<void>(done => this.server!.listen(0, '127.0.0.1', done));
    const address = this.server.address();
    if (address === null || typeof address === 'string') throw new Error('no port');
    return this.url = `http://127.0.0.1:${address.port}`;
  }

  async stop(): Promise<void> {
    this.server?.closeAllConnections();
    await new Promise(done => this.server?.close(done));
  }
}
