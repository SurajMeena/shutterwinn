import { useEffect, useState } from 'react';
import { cullEndpoint, json } from './cullApi';
import { defaults, presets, rankPhotos } from './pickRanking';
import './SmartPicks.css';

export function useSmartPicks(batch, group, photos, reset) {
  const [mode, setMode] = useState('balanced');
  const [custom, setCustom] = useState(defaults);
  const [reference, setReference] = useState(null);
  const [response, setResponse] = useState(null);
  const enabled = photos.length > 1 && group.type !== 'Exact byte matches';
  const hasFaces = photos.some(p => p.file.faces?.length);
  const hasSmile = photos.some(p => p.file.faces?.some(f => Number.isFinite(f.smile)));
  const scope = JSON.stringify([batch, group?.id, group?.members]);
  const ref = reference && reference.batch === batch && (reference.remember || reference.scope === scope) ? reference : null;
  const active = !enabled || (['me', 'group'].includes(mode) && !hasFaces) || (mode === 'smile' && !hasSmile)
    ? 'balanced' : mode;
  const requestKey = active === 'me' && ref ? JSON.stringify([scope, ref.source, ref.indices]) : null;
  const result = requestKey && response?.key === requestKey ? response : null;

  useEffect(() => {
    if (!requestKey || result) return;
    let current = true;
    json(cullEndpoint(batch, '/match-faces'), { group: group.id, source: ref.source, indices: ref.indices })
      .then(matches => { if (current) setResponse({ key: requestKey, matches }); })
      .catch(error => { if (current) setResponse({ key: requestKey, error: error.message }); });
    return () => { current = false; };
  }, [batch, group?.id, requestKey, ref, result]);

  useEffect(() => {
    if (reference && !ref) {
      setReference(null);
      setResponse(null);
      setMode('balanced');
    }
  }, [reference, ref]);

  function change(next, person = null) {
    setMode(next);
    setReference(person && { ...person, batch, scope });
    setResponse(null);
    reset();
  }
  const rows = rankPhotos(photos, active, result?.matches, custom);
  return { enabled, mode: active, rows, change, hasSmile, hasFaces, ref, result, custom,
    adjust: value => { setCustom(value); reset(); },
    clear: () => { change('balanced'); setCustom(defaults); } };
}

function Crop({ batch, file, face }) {
  const [w, h] = file.previewSize || file.size;
  const [x, y, r, b] = face.box;
  const side = Math.min(w, h, 1.45 * Math.max((r - x) * w, (b - y) * h));
  const offset = (center, size) => -100 * Math.max(0, Math.min(size - side, center * size - side / 2)) / side;
  return <span className="smart-crop"><img alt="" loading="lazy" src={cullEndpoint(batch, '/preview/' + file.id)}
    style={{ width: w * 100 / side + '%', left: offset((x + r) / 2, w) + '%', top: offset((y + b) / 2, h) + '%' }} /></span>;
}

function ChoosePeople({ batch, rows, change }) {
  const photos = rows.filter(row => row.file.faces?.length);
  const [source, setSource] = useState(() => photos.reduce((a, b) => a.file.faces.length >= b.file.faces.length ? a : b).id);
  const [indices, setIndices] = useState([]);
  const [remember, setRemember] = useState(false);
  const { file } = photos.find(p => p.id === source) || photos[0];
  return <>
    <div className="smart-line"><strong>Choose yourself or several people</strong>
      <select aria-label="Reference photo" value={source} onChange={e => { setSource(e.target.value); setIndices([]); }}>
        {photos.map(p => <option key={p.id} value={p.id}>{p.file.name}</option>)}
      </select>
    </div>
    <div className="smart-strip">{file.faces.map((face, i) =>
      <button type="button" key={i} aria-label={'Face ' + (i + 1)} aria-pressed={indices.includes(i)}
        onClick={() => setIndices(indices.includes(i) ? indices.filter(n => n !== i) : [...indices, i])}>
        <Crop batch={batch} file={file} face={face} />
      </button>)}</div>
    <div className="smart-line">
      <button type="button" className="btn btn--primary btn--sm" disabled={!indices.length}
        onClick={() => change('me', { source, indices, remember })}>Find best shots</button>
      <label><input type="checkbox" checked={remember} onChange={e => setRemember(e.target.checked)} /> Use across this batch</label>
      <span>Matches locally in this tab. No face profile is saved.</span>
    </div>
  </>;
}

const labels = { smile: 'Smile', eyes: 'Open eyes', detail: 'Face detail', sharpness: 'Sharpness', exposure: 'Exposure', framing: 'Framing' };

export default function SmartPicks({ batch, group, picks, openPhoto, busy }) {
  const { mode, rows, change, hasFaces, hasSmile, ref: person, result, custom, adjust } = picks;
  if (!picks.enabled) return null;
  const matched = rows.filter(r => r.faces.length);
  const legacy = hasFaces && !rows.some(r => r.file.faces?.some(f => 'smile' in f));
  return <fieldset disabled={busy} aria-label="Smart picks" className="smart-picks">
    <div className="smart-line"><strong>Smart picks</strong>
      {Object.entries(presets).map(([key, label]) => {
        if ((!hasFaces && ['group', 'me'].includes(key)) || (!hasSmile && key === 'smile')) return null;
        return <button type="button" className="smart-mode" key={key} aria-pressed={key === mode}
          onClick={() => { if (key !== mode) change(key); }}>{label}</button>;
      })}
    </div>
    {legacy && <span>Scan these photos again to compare smiles and facial detail.</span>}
    {mode === 'custom' && <div className="smart-line">
      {Object.keys(custom).filter(k => rows.some(r => Number.isFinite(r.values[k]))).map(k =>
        <label key={k}>{labels[k]} <input type="range" min="0" max="5" value={custom[k]}
          onChange={e => adjust({ ...custom, [k]: Number(e.target.value) })} /></label>)}
      <button type="button" className="btn btn--ghost btn--sm" onClick={() => adjust(defaults)}>Reset</button>
    </div>}
    {mode === 'me' && !person && <ChoosePeople key={group.id} batch={batch} rows={rows} change={change} />}
    {mode === 'me' && person && <>
      <div className="smart-line"><span role="status">{result?.error || (!result ? 'Matching faces locally…' :
        matched.length + ' of ' + rows.length + ' frames matched · Check the faces before keeping')}
      </span><button type="button" className="btn btn--ghost btn--sm" onClick={() => change('me')}>Change people</button></div>
      {matched.length > 0 && <div className="smart-strip">{matched.map(row =>
        <button type="button" key={row.id} aria-label={'Open ' + row.file.name} title={row.file.name}
          onClick={e => openPhoto(row.id, row.file, e.currentTarget)}>
          <span>{row.faces.map((face, i) => <Crop key={i} batch={batch} file={row.file} face={face} />)}</span>
          <small>{row.caution[0] || row.good[0] || row.file.name}</small>
        </button>)}</div>}
    </>}
    {mode !== 'me' && mode !== 'balanced' && !rows.some(r => r.eligible) && <span>No measurements for this preference.</span>}
  </fieldset>;
}
