import { useEffect, useState } from 'react';
import { Footer, Nav } from './components/ui';
import { Admin } from './views/Admin';
import { Board } from './views/Board';
import { Invest } from './views/Invest';
import { Landing } from './views/Landing';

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
  const view =
    route === '#/invest' ? <Invest /> : route === '#/board' ? <Board /> : route === '#/admin' ? <Admin /> : <Landing />;
  return (
    <>
      <div className="grain" aria-hidden />
      <Nav route={route} />
      {view}
      <Footer />
    </>
  );
}
