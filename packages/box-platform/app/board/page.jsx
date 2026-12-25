import Board from '../../components/Board.jsx';
import { Title } from '../../components/ui.jsx';

export const metadata = { title: 'Open bounties, omakase-box' };

export default function Page() {
  return (
    <>
      <Title sub="Solve one on GitHub. If yours is accepted, you get paid.">
        Open bounties
      </Title>
      <Board />
      <p className="mt-12 text-sm text-soft">Titles are the posters&apos; own words. First, <a href="/how/#hand-off">delegate stuck work</a>, or <a href="/how/#answer">find work to solve</a>. For programs: the <a href="/bounties.json">JSON feed</a> and <a href="/agents/">agent instructions</a>.</p>
    </>
  );
}
