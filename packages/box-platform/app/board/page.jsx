import Board from '../../components/Board.jsx';
import { Title } from '../../components/ui.jsx';

export const metadata = { title: 'Open bounties, omakase-box', alternates: { types: { 'application/json': '/bounties.json' } } };

export default function Page() {
  return (
    <>
      <Title className="board-head" sub="Solve one on GitHub. If yours is accepted, you get paid.">
        Open bounties
      </Title>
      <Board />
    </>
  );
}
