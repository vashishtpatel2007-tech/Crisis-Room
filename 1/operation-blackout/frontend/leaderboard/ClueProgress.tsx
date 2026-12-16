import './ClueProgress.css';

export function ClueProgress({
  solved,
  total,
  tone,
}: {
  solved: number;
  total: number;
  tone: 'finished' | 'active' | 'waiting';
}) {
  const ratio = total > 0 ? Math.min(100, Math.max(0, (solved / total) * 100)) : 0;
  return (
    <div className="cr-progress" data-tone={tone} aria-label={`${solved} of ${total} clues solved`}>
      <span className="cr-progress-count">
        <b>{solved}</b>/{total}
      </span>
      <span className="cr-bar" aria-hidden="true">
        <i style={{ width: `${ratio}%` }} />
      </span>
    </div>
  );
}
