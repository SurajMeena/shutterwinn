import { useId } from 'react';

export default function PhotoCard({
  name, src, selected = false, done = false, selectionLabel, onSelect, zoom, children, reviewStatus,
}) {
  const reviewStatusId = useId();
  return (
    <li className={`photo${selected ? ' is-selected' : ''}${done ? ' is-done' : ''}`}>
      <div className="photo__media">
        <div
          className="photo__frame"
          role={onSelect ? 'checkbox' : undefined}
          aria-checked={onSelect ? selected : undefined}
          aria-label={onSelect ? selectionLabel : undefined}
          aria-describedby={reviewStatus ? reviewStatusId : undefined}
          tabIndex={onSelect ? 0 : undefined}
          onClick={onSelect}
          onKeyDown={onSelect ? (event) => {
            if (event.key === ' ' || event.key === 'Enter') {
              event.preventDefault();
              onSelect();
            }
          } : undefined}
        >
          <img crossOrigin="anonymous" className="photo__img" src={src} alt="" loading="lazy" />
          {onSelect && <span className="check-badge" aria-hidden="true">✓</span>}
        </div>
        {zoom}
      </div>
      <p className={`photo__name${reviewStatus ? ' photo__name--reviewed' : ''}`}
        title={reviewStatus ? `${name} · ${reviewStatus}` : name}>{name}</p>
      {reviewStatus && <span id={reviewStatusId} className="sr-only">{reviewStatus}</span>}
      {children}
    </li>
  );
}
