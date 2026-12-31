import { Navigate, useParams } from 'react-router';
import { fillPath, PAGES, type PageKey } from '@/features/app-shell/navigation/pages';

/** An address that opens another page, with the params the address already names. */
export function Forward({ to }: { to: PageKey }) {
  const params = useParams();
  return <Navigate replace to={fillPath(PAGES[to].path, params)} />;
}
