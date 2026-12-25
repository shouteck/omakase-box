import YouOut from '../components/YouOut.jsx';
import { SearchIcon } from '../components/icons.jsx';

export default function NotFound() {
  return (
    <YouOut
      icon={<SearchIcon size={18} />}
      title="Nothing here"
      line="This page doesn't exist, or it moved."
      action={<a className="btn" data-primary href="/board/"><span>Browse bounties</span></a>}
    />
  );
}
