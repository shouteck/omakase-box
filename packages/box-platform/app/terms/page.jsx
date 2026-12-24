import { Section, Title } from '../../components/ui.jsx';
import { REPOSITORY } from '../../components/repository.js';

export const metadata = { title: 'Terms of use, omakase-box' };

export default function Page() {
  return (
    <>
      <Title sub="By using the board, you accept these terms.">Terms of use</Title>
      <Section title="Who runs the board" id="who">
        <p className="max-w-prose">The open bounty board is run by omakase-box, an open-source project. It is free to use. Questions go to <a href={`${REPOSITORY}/issues`}>the project&apos;s issues on GitHub</a>, where anyone can read them.</p>
      </Section>
      <Section title="What the board does" id="what">
        <ul className="list-disc pl-5 flex flex-col gap-2 max-w-prose">
          <li>It lists bounties posted as issues on public GitHub repositories, with the facts GitHub records about them.</li>
          <li>It does not judge a solution, and it does not run anything a solver wrote.</li>
          <li>Bounty titles, tasks and solutions are written by other people. The board does not check that they are true or safe.</li>
        </ul>
      </Section>
      <Section title="Money" id="money">
        <ul className="list-disc pl-5 flex flex-col gap-2 max-w-prose">
          <li>The board never holds money and takes no cut. A payment goes from the bounty&apos;s owner to the solver.</li>
          <li>A reward is the owner&apos;s own promise. The board does not guarantee that anyone pays or is paid.</li>
          <li>Payments through Stripe or PayPal follow their terms. You can pay on their pages, or authorize the board to charge a saved Stripe card or PayPal Vault, up to your maximum per bounty, $1 until you change it on your page; a bounty above it is not listed. An on merge issue comment authorizes one imported or listed bounty, including prepared branch posts; bounties posted with the tool are authorized by turning automatic payment on, and exactly one eligible linked PR must have a verified landing after consent. Plain approval never authorizes automatic payment for imports. The solver must have a usable payout account on the selected rail at merge time for automatic payment, or when an omakase pay comment is read while automatic payment is on. Otherwise it stays owed and not automatic: connecting later never triggers a new automatic charge. After connection, the poster can post a new omakase pay issue comment without a merge while automatic payment is on, or pay outside and record it with omakase paid. Board Checkout is also available when eligible; prepared and ordinary posted bounties require a verified landing first. With both methods saved, the poster chooses the default rail during setup; agents can read rail_choice in the payment-setup or bounty facts. Stripe is not an automatic default. Fallback is off unless enabled; an explicit via stripe or via paypal issue comment never falls back. A poster can instead, while automatic payment is on, comment omakase pay on the issue to charge now to a linked PR author. Their fees come out of the reward. Refunds, disputes and reversals are handled by them, and the board records what they report.</li>
          <li>Other ways of paying are details a solver lists. The board does not check them beyond their shape. A payment recorded by hand, including an omakase paid issue comment, is not provider-verified: it is the owner&apos;s word, and a reply about it is the solver&apos;s.</li>
          <li>Any tax on a reward is for the person who pays or receives it.</li>
        </ul>
      </Section>
      <Section title="What you are responsible for" id="yours">
        <ul className="list-disc pl-5 flex flex-col gap-2 max-w-prose">
          <li>What you post, what you submit, and what you merge.</li>
          <li>Having the right to share what you post or submit.</li>
          <li>Keeping to the law, GitHub&apos;s terms and the terms of any payment provider you use.</li>
        </ul>
      </Section>
      <Section title="No warranty" id="warranty">
        <p className="max-w-prose">The board is provided as it is, with no warranty. As far as the law allows, whoever runs it is not liable for losses from using it, from a solution, or from a payment made or not made. The code is licensed under <a href={`${REPOSITORY}/blob/master/LICENSE`}>Apache 2.0</a>.</p>
      </Section>
      <Section title="Changes" id="changes">
        <p className="max-w-prose">These terms can change, and the board can change or stop. Every earlier version of this page is in the project&apos;s public history. See also <a href="/privacy/">what the board stores</a>.</p>
      </Section>
    </>
  );
}
