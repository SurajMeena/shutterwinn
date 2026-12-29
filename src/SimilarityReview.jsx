import MatchAI, { useMatchAI } from './MatchAI';
import { useEffect, useRef, useState } from 'react';
import { cullEndpoint, json, primary } from './cullApi';

export const PRESETS = {
  'near-identical': ['Near-identical', 'Exact copies and closely aligned photos with the same framing.'],
  'similar-shots': ['Similar shots', 'Bursts, look-alikes, and close changes in framing.'],
  'same-scene': ['Same scene', 'Checks wider changes in zoom, framing, and time.'],
};

export function PresetSelect({ value, onChange, disabled }) {
  return <label>Similarity preset
    <select name="similarity" value={value} disabled={disabled} onChange={(event) => onChange(event.target.value)}>
      {Object.entries(PRESETS).map(([key, [label]]) => <option key={key} value={key}>{label}</option>)}
    </select>
  </label>;
}

export default function SimilarityReview({ mode, batch, units, version, initial, photos, onApply, onClose }) {
  const dialog = useRef(null);
  const active = useRef(false);
  const [selected, setSelected] = useState(initial);
  const ai = useMatchAI(selected !== 'near-identical');
  const [wanted, setWanted] = useState(photos.slice(0, 32));
  const [query, setQuery] = useState('');
  const [preview, setPreview] = useState(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const presets = mode === 'similarity';

  useEffect(() => {
    active.current = true;
    const node = dialog.current;
    node.showModal();
    return () => {
      active.current = false;
      node.close();
    };
  }, []);

  async function run(task) {
    setBusy(true);
    setError('');
    setNotice('');
    try { await task(); }
    catch (failure) { if (active.current) setError(failure.message); }
    finally { if (active.current) setBusy(false); }
  }

  const matches = [...units.values()].filter((unit) =>
    wanted.includes(unit.id) || unit.files.some((file) => file.name.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())));
  const ready = wanted.length >= 2;
  return <dialog ref={dialog} className="cull-dialog cull-similarity" aria-label={presets ? 'Similarity settings' : 'Correct groups'} closedby={busy ? 'none' : 'any'} onCancel={onClose}>
    <h2>{presets ? 'Similarity settings' : 'Correct groups'}</h2>
    {presets ? <div className="cull-fields">
      <PresetSelect disabled={busy} value={selected} onChange={(value) => { setSelected(value); setPreview(null); }} />
      <p className="cull-field-hint">{PRESETS[selected][1]}</p>
      {selected !== 'near-identical' && <MatchAI ai={ai} disabled={busy} onChange={() => setPreview(null)} />}
      {!ai.cloud && <p className="cull-field-hint">This preview runs on your device. No photo data goes to external servers.</p>}
      <div className="cull-similarity-buttons">
        <button type="button" className="btn btn--primary" disabled={busy || !ai.valid} onClick={() => run(async () => {
          setPreview(null);
          const result = await json(cullEndpoint(batch, '/similarity-preview'), { version, preset: selected, ...ai.options });
          if (active.current) setPreview(result);
        })}>{busy ? 'Working…' : 'Preview changes'}</button>
        {!ai.cloud && <button type="button" className="btn btn--outline" disabled={busy} onClick={() => run(async () => {
          await json('/api/cull/similarity-settings', { preset: selected, aiReview: ai.provider === 'local' });
          if (active.current) setNotice('Saved as your default for new scans.');
        })}>Use as my default</button>}
      </div>
      {preview && <>
        <p role="status">{preview.added.length} groups added or changed · {preview.removed.length} previous groups changed or removed</p>
        {preview.warning && <p>{preview.warning}</p>}
        {(preview.added.length > 0 || preview.removed.length > 0) && <div className="cull-group-change-list">
          {[['New groups', preview.added], ['Previous groups', preview.removed]].map(([label, groups]) => groups.length > 0 &&
            <details key={label} open={label === 'New groups'}><summary>{label} ({groups.length})</summary>
              <ul>{groups.map((group, index) => <li key={index}>{group.type} · {group.files.join(', ')}</li>)}</ul>
            </details>)}
        </div>}
        <button type="button" className="btn btn--primary" disabled={busy} onClick={() => run(async () => {
          const result = await json(cullEndpoint(batch, '/apply-similarity'), { version, token: preview.token });
          if (active.current) onApply(result);
        })}>Apply to this batch</button>
      </>}
    </div> : <div className="cull-fields">
      <label>Find photos by filename <input type="search" value={query} onChange={(event) => setQuery(event.target.value)} /></label>
      <p role="status">{wanted.length} selected</p>
      <ul className="cull-action-list cull-correction-list">{matches.map((unit) => {
        const file = primary(unit);
        return <li key={unit.id}><label className="cull-check">
          <input type="checkbox" checked={wanted.includes(unit.id)} disabled={busy || (wanted.length >= 32 && !wanted.includes(unit.id))}
            onChange={(event) => setWanted(event.target.checked ? [...wanted, unit.id] : wanted.filter((key) => key !== unit.id))} />
          <img crossOrigin="anonymous" src={cullEndpoint(batch, `/preview/${file.id}`)} loading="lazy" alt="" />{file.name}
        </label></li>;
      })}</ul>
      {!ai.cloud && <p className="cull-field-hint">This preview runs on your device. No photo data goes to external servers.</p>}
      <div className="cull-similarity-buttons">{[['together', 'Group together'], ['separate', 'Keep separate']].map(([action, label]) =>
        <button type="button" key={action} className="btn btn--outline" disabled={busy || !ready} onClick={() => run(async () => {
          const result = await json(cullEndpoint(batch, '/group-photos'), { version, action, photos: wanted });
          if (active.current) onApply(result);
        })}>{label}</button>)}</div>
    </div>}
    {error && <p role="alert" className="error-banner">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    <button type="button" className="btn btn--outline btn--sm" onClick={onClose}>Close</button>
  </dialog>;
}
