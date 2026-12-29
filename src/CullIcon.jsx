const paths = {
  lock: 'M6 10h12a2 2 0 0 1 2 2v8H4v-8a2 2 0 0 1 2-2ZM8 10V7a4 4 0 0 1 8 0v3m-4 4v2',
  display: 'M4 5h16v11H4zM8 20h8m-4-4v4',
  sun: 'M12 2v2m0 16v2M2 12h2m16 0h2M4.93 4.93l1.42 1.42m11.3 11.3 1.42 1.42m0-14.14-1.42 1.42m-11.3 11.3-1.42 1.42M16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0Z',
  moon: 'M20.6 15.5A9 9 0 0 1 8.5 3.4 9 9 0 1 0 20.6 15.5Z',
  chevron: 'm6 9 6 6 6-6',
  add: 'M12 5v14M5 12h14',
  compare: 'M9 5H5a1 1 0 0 0-1 1v12a1 1 0 0 0 1 1h4m6-14h4a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1h-4M12 3v18',
  settings: 'M4 7h5m4 0h7M4 17h10m4 0h2M9 4v6m5 4v6',
  undo: 'M9 5 4 10l5 5M4 10h10a5 5 0 0 1 0 10h-2',
  download: 'M12 3v12m-4-4 4 4 4-4M4 16v4h16v-4',
  trash: 'M4 6h16m-14 0 1 14h10l1-14M9 6V3h6v3m-5 4v6m4-6v6',
  restore: 'M3 12a9 9 0 1 1 3 7M3 12V5m0 7h7m2-5v5l3 2',
  keep: 'm5 12 4 4L19 6',
  discard: 'M6 12h12',
  flag: 'M5 21V4m0 1c5-4 9 4 14 0v10c-5 4-9-4-14 0',
  face: 'M4 8V4h4m8 0h4v4m0 8v4h-4m-8 0H4v-4m4-6h.01m7.99 0h.01M9 14c1.5 2 4.5 2 6 0',
  more: 'M5 12h.01m6.99 0h.01m6.99 0h.01',
  expand: 'M9 4H4v5m11-5h5v5M4 15v5h5m11-5v5h-5',
  close: 'm6 6 12 12M18 6 6 18',
  previous: 'm14 6-6 6 6 6',
  next: 'm10 6 6 6-6 6',
  chain: 'M9 17H7A5 5 0 0 1 7 7h2m6 0h2a5 5 0 1 1 0 10h-2M8 12h8',
  info: 'M12 11v5m0-8h.01M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0Z',
};

export default function CullIcon({ name }) {
  return <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={paths[name]} />
  </svg>;
}

export function CullIconButton({ icon, label, className = '', children, ...props }) {
  return <button {...props} type="button" className={`cull-icon-button ${className}`} aria-label={label} title={props.title || label}>
    <CullIcon name={icon} />{children}
  </button>;
}
