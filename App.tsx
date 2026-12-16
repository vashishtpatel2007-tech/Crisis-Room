import { useEffect, useState } from 'react';
import { Footer, Nav } from './ui';
import { openPreview, usePreviewPresence } from './EventSession';
import { EventAdmin } from './EventAdmin';
import { Board } from './3/frontend/src/views/Board';
import { Invest } from './3/frontend/src/views/Invest';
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
  usePreviewPresence();
  if (route === '#/leaderboard' || (openPreview && route === '#/board')) return <EventLeaderboard />;

  const views: Record<string, React.ReactNode> = {
    '#/round-1': <RoundOne />,
    '#/round-2': <RoundTwo />,
    '#/round-3': <Invest />,
    '#/invest': <Invest />,
    '#/board': <Board />,
    '#/admin': <EventAdmin />,
  };
  return (
    <>
      <div className="grain" aria-hidden />
      <Nav route={route} />
      {openPreview && <div className="wrap mono-label" style={{ paddingBlock: 12 }}>Local rehearsal · Sample scoring</div>}
      {views[route] ?? <EventHome />}
      <Footer />
    </>
  );
}
