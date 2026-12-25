import Board from '../../components/Board.jsx';

export const metadata = { title: 'Open bounties, omakase-box', alternates: { types: { 'application/json': '/bounties.json' } } };

// The page head (Open and Completed, with their totals) is the board's own: it follows the address.
export default function Page() {
  return <Board />;
}
