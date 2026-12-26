import { useEffect, useRef, useState } from 'react';
import { cullEndpoint, fileSize } from './cullApi';
import { CullIconButton } from './CullIcon';
import './CompareViewer.css';

const CENTER = [.5, .5];
const FIT = { scale: null, center: CENTER };
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const supported = (file) => file.previewKind === 'Decoded image';
const fitScale = (size, file) => size ? Math.min(1, ...size.map((value, axis) => value / file.size[axis])) : 0;
const arrows = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
const decisions = { keep: 'Keep', discard: 'Proposed discard', flag: 'Flagged' };
const zoomStep = 1.25;

function bounded(center, viewport, file, scale) {
  if (!viewport || !scale) return CENTER;
  return center.map((value, axis) => {
    const margin = Math.min(.5, viewport[axis] / (2 * file.size[axis] * scale));
    return clamp(value, margin, 1 - margin);
  });
}

function ComparePane({ item, batch, viewport, view, active, onMeasure, onFocus, onPan, onZoom, onToggleFit, onExpand }) {
  const { id, file, decision } = item;
  const stage = useRef(null);
  const pointer = useRef(null);
  const [dragging, setDragging] = useState(false);
  const [quality, setQuality] = useState('preview');
  const scale = view.scale || fitScale(viewport, file);
  const center = bounded(view.center, viewport, file, scale);
  const [width, height] = file.size.map((dimension) => dimension * scale);
  const previewScale = file.previewSize ? Math.min(...file.previewSize.map((value, axis) => value / file.size[axis])) : 0;
  const detail = !supported(file) ? false : scale > previewScale + .01 || quality === 'native';
  const position = scale && viewport ? {
    width, height, transform: `translate(${viewport[0] / 2 - center[0] * width}px, ${viewport[1] / 2 - center[1] * height}px)`,
  } : undefined;
  const stillPreview = !supported(file) || quality === 'unavailable';
  const detailURL = cullEndpoint(batch, `/detail/${file.id}`);

  useEffect(() => {
    const node = stage.current;
    const observer = new ResizeObserver(([entry]) => onMeasure(id, [entry.contentRect.width, entry.contentRect.height]));
    observer.observe(node);
    return () => observer.disconnect();
  }, [id, onMeasure]);

  useEffect(() => {
    const node = stage.current;
    function wheel(event) {
      if (!scale) return;
      event.preventDefault();
      const box = node.getBoundingClientRect();
      const anchor = [event.clientX - box.left - box.width / 2, event.clientY - box.top - box.height / 2];
      const exponent = clamp(-event.deltaY * (event.deltaMode ? .025 : .0025), -.45, .45);
      onZoom(id, (currentScale) => currentScale * Math.exp(exponent), anchor);
    }
    node.addEventListener('wheel', wheel, { passive: false });
    return () => node.removeEventListener('wheel', wheel);
  }, [id, onZoom, scale]);

  function start(event) {
    if (!event.isPrimary || event.button !== 0 || !scale) return;
    event.currentTarget.focus({ preventScroll: true });
    pointer.current = [event.pointerId, event.clientX, event.clientY];
    event.currentTarget.setPointerCapture(event.pointerId);
    setDragging(true);
  }

  function move(event) {
    if (pointer.current?.[0] !== event.pointerId || !width || !height) return;
    const [, x, y] = pointer.current;
    pointer.current = [event.pointerId, event.clientX, event.clientY];
    onPan(id, [(x - event.clientX) / width, (y - event.clientY) / height]);
  }

  function end() {
    pointer.current = null;
    setDragging(false);
  }

  return (
    <article className={`detail-pane${active ? ' is-active' : ''}`}>
      <div className={`detail-canvas${dragging ? ' is-dragging' : ''}`} ref={stage}
        role="group" tabIndex={0} aria-label={`Pan and zoom ${file.name}`} onFocus={() => onFocus(id)}
        onPointerDown={start} onPointerMove={move} onPointerUp={end} onPointerCancel={end} onLostPointerCapture={end}
        onDoubleClick={() => onToggleFit(id)} onKeyDown={(event) => {
          const arrow = arrows[event.key];
          if (!arrow && !['+', '=', '-', '0', '1'].includes(event.key)) return;
          event.preventDefault();
          if (arrow) onPan(id, arrow.map((delta, axis) => delta * (event.shiftKey ? 150 : 45) / (axis ? height : width)));
          else if (event.key === '0') onZoom(id, null);
          else if (event.key === '1') onZoom(id, 1);
          else onZoom(id, event.key === '-' ? scale / zoomStep : scale * zoomStep);
        }}>
        <img crossOrigin="anonymous" className="detail-layer" src={cullEndpoint(batch, `/preview/${file.id}`)} style={position} draggable={false} alt={file.name} />
        {detail && quality !== 'unavailable' && <img crossOrigin="anonymous" className="detail-layer detail-native" src={detailURL}
          alt="" aria-hidden="true" draggable={false} style={{ ...position, opacity: quality === 'native' ? 1 : 0 }}
          onLoad={() => setQuality('native')} onError={() => setQuality('unavailable')} />}
      </div>
      <CullIconButton icon="expand" className="detail-expand" label={`Enlarge ${file.name}`} onClick={(event) => onExpand(id, file, event.currentTarget)} />
      <div className="detail-file">
        <strong title={file.name}>{file.name}</strong>
        <span>{[file.size.join(' × '), fileSize(file.bytes), stillPreview ? 'Preview only' :
          detail && quality !== 'native' ? 'Loading detail…' : ''].filter(Boolean).join(' · ')}</span>
        {decisions[decision] && <span className={`detail-decision detail-decision--${decision}`}>{decisions[decision]}</span>}
      </div>
    </article>
  );
}

export default function CompareViewer({ batch, photos, selected, onReplace, initialLinked, onExpand, onClose }) {
  const modal = useRef(null);
  const [sizes, setSizes] = useState({});
  const [views, setViews] = useState({});
  const [linked, setLinked] = useState(initialLinked);
  const [focused, setFocused] = useState(selected[0]);
  const active = selected.includes(focused) ? focused : selected[0];
  const byId = new Map(photos.map((photo) => [photo.id, photo]));
  const activeFile = byId.get(active).file;
  const current = views[active] || FIT;
  const fit = fitScale(sizes[active], activeFile);
  const scale = current.scale || fit;

  useEffect(() => {
    const node = modal.current;
    node.showModal();
    return () => node.close();
  }, []);

  // Keep the measurement callback stable so pointer updates do not recreate observers.
  const onMeasure = useRef((id, size) => {
    setSizes((previous) => {
      const old = previous[id];
      return old?.[0] === size[0] && old?.[1] === size[1] ? previous : { ...previous, [id]: size };
    });
  }).current;

  function apply(id, adjust) {
    setFocused(id);
    setViews((old) => {
      const source = old[id] || (linked ? old[active] : null) || FIT;
      const next = adjust(source, byId.get(id).file, sizes[id]);
      const targets = linked ? selected : [id];
      return { ...old, ...Object.fromEntries(targets.map((key) => [key, next])) };
    });
  }

  function pan(id, delta) {
    apply(id, (view, file, size) => {
      const amount = view.scale || fitScale(size, file);
      const center = bounded(view.center, size, file, amount);
      return { ...view, center: bounded(center.map((value, axis) => value + delta[axis]), size, file, amount) };
    });
  }

  function zoom(id, amount, anchor = [0, 0]) {
    apply(id, (view, file, size) => {
      if (amount === null || !size) return FIT;
      const imageFit = fitScale(size, file);
      const currentScale = view.scale || imageFit;
      const requested = typeof amount === 'function' ? amount(currentScale) : amount;
      const next = clamp(requested, imageFit, 3);
      if (next === imageFit && requested !== 1) return FIT;
      const center = bounded(view.center, size, file, currentScale);
      return { scale: next, center: bounded(center.map((value, axis) =>
        value + anchor[axis] * (1 / currentScale - 1 / next) / file.size[axis]), size, file, next) };
    });
  }

  function choosePhoto(id) {
    onReplace(active, id);
    setFocused(id);
  }

  return (
    <dialog ref={modal} className="detail-viewer" aria-labelledby="detail-title" onCancel={(event) => { event.preventDefault(); onClose(); }}>
      <header className="detail-toolbar">
        <div><h2 id="detail-title">Compare fine detail</h2><p>{selected.length} of {photos.length} photos in view</p></div>
        <CullIconButton icon="close" className="detail-close" label="Close comparison" onClick={onClose} autoFocus />
        <div className="detail-controls" aria-label="Zoom controls">
          <div className="detail-presets" role="group" aria-label="Zoom presets">
            <button type="button" aria-pressed={current.scale === null} onClick={() => zoom(active, null)}>Fit</button>
            <button type="button" aria-label="Actual size" title="Actual size" aria-pressed={current.scale === 1} disabled={!fit} onClick={() => zoom(active, 1)}>100%</button>
          </div>
          <div className="detail-step" role="group" aria-label="Zoom level">
            <button type="button" aria-label="Zoom out" disabled={!scale || scale <= fit} onClick={() => zoom(active, scale / zoomStep)}>−</button>
            <output aria-label="Zoom percentage">{scale ? `${Math.round(scale * 100)}%` : '—'}</output>
            <button type="button" aria-label="Zoom in" disabled={!scale || scale >= 3} onClick={() => zoom(active, scale * zoomStep)}>+</button>
          </div>
          <button type="button" onClick={() => setViews({})} disabled={!Object.values(views).some(view => view.scale !== null)}
            title="Reset zoom and pan for every photo in this group">Reset all</button>
          <CullIconButton icon="chain" label="Sync zoom and pan" aria-pressed={linked} onClick={() => setLinked(!linked)} />
        </div>
      </header>
      <div className="detail-grid" data-count={selected.length}>
        {selected.map((id) => {
          const view = views[id] || (linked ? current : FIT);
          return <ComparePane key={id} batch={batch} item={byId.get(id)} viewport={sizes[id]}
            view={view} active={id === active} onMeasure={onMeasure}
            onFocus={setFocused} onPan={pan} onZoom={zoom} onExpand={onExpand}
            onToggleFit={(key) => zoom(key, view.scale === null ? 1 : null)} />;
        })}
      </div>
      <footer className="detail-footer">
        {photos.length > selected.length && <div className="detail-photo-chooser">
          <div className="detail-targets" role="group" aria-label="Choose a pane to replace">
            <span>Replace</span>
            {selected.map((id, index) => {
              const label = `Pane ${index + 1}`;
              return <button key={id} type="button" aria-pressed={id === active} onClick={() => setFocused(id)}>{label}</button>;
            })}
          </div>
          <ul className="detail-strip" aria-label="Group photos">
            {photos.map(({ id, file }) => (
              <li key={id}><button type="button" aria-label={`Show ${file.name} in selected pane`} aria-pressed={selected.includes(id)}
                title={file.name} onClick={() => choosePhoto(id)}>
                <img crossOrigin="anonymous" src={cullEndpoint(batch, `/preview/${file.id}`)} alt="" loading="lazy" />
              </button></li>
            ))}
          </ul>
        </div>}
        <p>Scroll to zoom · Drag to move · Double-click to switch between Fit and 100%</p>
      </footer>
    </dialog>
  );
}
