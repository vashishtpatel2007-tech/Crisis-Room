import { useEffect, useState } from 'react';
import { Footer, Nav } from './ui';
import { Admin } from './3/frontend/src/views/Admin';
import { Board } from './3/frontend/src/views/Board';
import { Invest } from './3/frontend/src/views/Invest';
import { Landing } from './3/frontend/src/views/Landing';
import { RoundTwo } from './2/frontend/src/RoundTwo';
import { EventHome, EventLeaderboard } from './Event';
import { RoundOne } from './1/RoundOne';

function useRoute() {
  const read = () => (location.hash || '#/').split('?')[0];
  const [route, setRoute] = useState(read);
  useEffect(() => {
    const on = () => {
      setRoute(read());
      window.scrollTo(0, 0);
    };
    addEventListener('hashchange', on);
    return () => removeEventListener('hashchange', on);
  }, []);
  return route;
}

export function App() {
  const route = useRoute();
  const views: Record<string, React.ReactNode> = {
    '#/round-1': <RoundOne />,
    '#/round-2': <RoundTwo />,
    '#/round-3': <Landing />,
    '#/leaderboard': <EventLeaderboard />,
    '#/invest': <Invest />,
    '#/board': <Board />,
    '#/admin': <Admin />,
  };
  return (
    <>
      <div className="grain" aria-hidden />
      <Nav route={route} />
      {views[route] ?? <EventHome />}
      <Footer />
    </>
  );
}
