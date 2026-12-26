import { useEffect, useRef, useState } from 'react';
import { canRetryTrash, cullEndpoint, json, libraryMessages, openLibraryPort, primary, recordTrashProgress, trashJournalLabel } from './cullApi';

function Modal({ title, onClose, children, working, done }) {
  const dialog = useRef(null);
  useEffect(() => {
    const node = dialog.current;
    node.showModal();
    return () => node.close();
  }, []);
  return (
    <dialog ref={dialog} className="cull-dialog" aria-label={title} onCancel={event => working ? event.preventDefault() : onClose()}>
      <h2>{title}</h2>
      {children}
      <footer className="trash-footer">
        <button type="button" className={done ? 'btn btn--primary' : 'btn btn--outline'} disabled={working} onClick={onClose}>
          {working ? 'Please wait…' : done ? 'Done' : 'Cancel'}
        </button>
      </footer>
    </dialog>
  );
}

function cloudState(entry) {
  if (entry?.state === 'moved' || entry === 'Moved to Trash' || entry === 'Already in Google Photos Trash.') return 'moved';
  return entry ? 'unconfirmed' : 'pending';
}

function TrashSummary({ states, destination, working, message }) {
  const count = name => states.filter(state => state === name).length;
  const moved = count('moved');
  const restored = count('restored');
  const skipped = count('skipped');
  const uncertain = count('unconfirmed');
  const remaining = states.length - moved - restored - skipped - uncertain;
  const allMoved = moved === states.length;
  const details = [
    restored && `${restored} restored`, uncertain && `${uncertain} unconfirmed`,
    skipped && `${skipped} skipped`, remaining && `${remaining} ${working ? 'pending' : 'not processed'}`,
  ].filter(Boolean).join(' · ');
  return <div role="status" className="trash-summary" data-tone={working ? 'busy' : allMoved || restored === states.length ? 'success' : 'attention'}>
    <strong>{restored === states.length ? 'All items restored' : `${moved} of ${states.length} in ${destination} Trash`}</strong>
    {working ? <><progress aria-label="Trash progress" value={moved + skipped + uncertain} max={states.length} /><p>{message}</p></> : <>
      {details && restored !== states.length && <p>{details}</p>}
      {allMoved && <p>These items haven’t been permanently deleted. You can restore them from Trash.</p>}
      {!!uncertain && <p>Check Trash before retrying. We couldn’t verify every move.</p>}
      {!!remaining && <p>Processing stopped before all selected items were reached.</p>}
    </>}
  </div>;
}

export default function CullActions({ mode, onClose, batch, units, version, extensionId }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [working, setWorking] = useState(false);
  const [excluded, setExcluded] = useState({});
  const [states, setStates] = useState({});
  const [attempted, setAttempted] = useState({});
  const [runKeys, setRunKeys] = useState([]);
  const [outcomes, setOutcomes] = useState({});
  const [message, setMessage] = useState('');
  const [recovery, setRecovery] = useState(mode === 'restore');
  const operation = useRef(null);
  const cloud = mode === 'cloud';

  useEffect(() => {
    let active = true;
    const suffix = cloud ? '/cloud-plan' : mode === 'local' ? '/local-plan' : '/local-trash';
    json(cullEndpoint(batch, suffix), mode === 'restore' ? undefined : { version }).then((result) => {
      if (!active) return;
      setData(result);
      if (cloud) {
        const entries = JSON.parse(localStorage.getItem(`photo-sorter-cloud-${batch}`) || '{}');
        setStates(Object.fromEntries(Object.entries(entries).map(([key, entry]) => [key, trashJournalLabel(entry)])));
        setAttempted(entries);
        setExcluded(Object.fromEntries(Object.keys(entries).map((key) => [key, true])));
      }
      if (mode === 'local') setExcluded(Object.fromEntries(result.items.filter((item) => item.singleton).map((item) => [item.id, true])));
    }).catch((failure) => { if (active) setError(failure.message); });
    return () => {
      active = false;
      operation.current?.abort();
    };
  }, [batch, cloud, mode, version]);

  async function run(operation) {
    setWorking(true);
    setError('');
    try { await operation(); }
    catch (failure) { setError(failure.message); setWorking(false); }
  }

  async function startLocal() {
    await run(async () => {
      const selection = data.items.filter((item) => !excluded[item.id]);
      setRunKeys(selection.map(item => item.id));
      setMessage('Moving selected items to macOS Trash…');
      const results = await json(cullEndpoint(batch, '/local-trash'), {
        version, token: data.token, selected: selection.map((item) => item.id),
        singletons: selection.filter((item) => item.singleton).map((item) => item.id),
      });
      setData(results);
      setRecovery(true);
      setWorking(false);
    });
  }

  async function restore(id, chooseFolder = false) {
    await run(async () => {
      const picked = chooseFolder ? await json('/api/pick', { prompt: 'Choose the restore folder' }) : {};
      if (!chooseFolder || picked.path) setData(await json(cullEndpoint(batch, '/restore'), { id, folder: picked.path }));
      setWorking(false);
    });
  }

  const selectedCloud = cloud ? (data?.items || []).filter((item) => !excluded[item.key]) : [];

  async function startCloud(retryKey) {
    const controller = new AbortController();
    operation.current = controller;
    await run(async () => {
      const confirmed = await json(cullEndpoint(batch, '/cloud-plan'), { version });
      if (controller.signal.aborted) return;
      if (JSON.stringify(confirmed) !== JSON.stringify(data)) throw new Error('The review changed. Open a new review.');
      const journalKey = `photo-sorter-cloud-${batch}`;
      const journal = JSON.parse(localStorage.getItem(journalKey) || '{}');
      const items = retryKey
        ? confirmed.items.filter(({ key }) => key === retryKey && canRetryTrash(journal[key]))
        : selectedCloud.filter((item) => !journal[item.key]);
      if (!items.length) throw new Error('Choose a photo with an available Trash action.');
      setRunKeys(items.map(item => item.key));
      setOutcomes(previous => Object.fromEntries(Object.entries(previous).filter(([key, value]) => value === 'skipped' && !items.some(item => item.key === key))));
      const port = openLibraryPort(extensionId);
      setMessage('Connecting to the Google Photos account used for this batch…');
      try {
        await libraryMessages(port, { action: retryKey ? 'retryTrashLibrary' : 'trashLibrary', items }, (message) => {
          if (message.type !== 'progress') return;
          setMessage(retryKey ? 'Checking the photo in Google Photos…' : 'Moving the selected photos to Google Photos Trash…');
          const { key, state } = message;
          const label = recordTrashProgress(journal, message);
          setOutcomes(previous => ({ ...previous, [key]: state }));
          setStates((previous) => ({ ...previous, [key]: label || (state === 'skipped' ? 'Not moved' : 'Check Trash') }));
          setAttempted({ ...journal });
          setExcluded((previous) => ({ ...previous, [key]: state !== 'skipped' }));
          localStorage.setItem(journalKey, JSON.stringify(journal));
        }, controller.signal);
        setMessage('');
      } catch (failure) {
        setMessage('');
        throw failure;
      }
      setWorking(false);
    });
    operation.current = null;
  }

  const keys = runKeys.length ? runKeys : cloud
    ? (data?.items || []).filter(item => attempted[item.key]).map(item => item.key)
    : recovery ? Object.keys(data || {}) : [];
  function resultFor(key) {
    if (!cloud) {
      const item = recovery && data?.[key];
      if (item && item.files.some(file => file.recoveryError || file.restored) && item.state !== 'restored') return 'unconfirmed';
      const state = item?.state;
      if (state === 'moved' || state === 'restored') return state;
      return state ? 'unconfirmed' : 'pending';
    }
    if (working && outcomes[key] === 'opening') return 'pending';
    return outcomes[key] === 'skipped' ? 'skipped' : cloudState(attempted[key]);
  }
  const destination = cloud ? 'Google Photos' : 'macOS';
  const showResults = keys.length > 0 && (cloud || recovery || working);
  const title = working ? (recovery ? 'Restoring photos…' : 'Moving photos to Trash…')
    : showResults ? 'Trash results' : recovery ? 'macOS Trash and recovery' : `Review ${destination} Trash`;
  return (
    <Modal title={title} onClose={onClose} working={working} done={showResults || recovery}>
      {showResults && <TrashSummary states={keys.map(resultFor)} destination={destination}
        working={working} message={recovery ? 'Restoring selected files…' : message} />}
      {error && <p role="alert" className="error-banner">{error}</p>}
      {!data && !error && <p role="status">Loading review…</p>}
      {data && cloud && (
        <form onSubmit={(event) => { event.preventDefault(); startCloud(); }} className="cull-fields">
          {!showResults && <p>Choose which photos to move to Google Photos Trash. Local copies will stay on this computer.</p>}
          <ul className="cull-action-list">
            {data.items.map((item) => (
              <li key={item.key}>
                <img crossOrigin="anonymous" alt="" src={cullEndpoint(batch, `/preview/${primary(units.get(item.key)).id}`)} />
                <div className="cull-cloud-item">
                  {attempted[item.key] ? <strong>{item.filename}</strong> : <label className="cull-cloud-selection">
                    <input type="checkbox" checked={!excluded[item.key]} disabled={working || !!attempted[item.key]}
                      onChange={(event) => setExcluded({ ...excluded, [item.key]: !event.target.checked })} />
                    {item.filename}
                  </label>}
                  {states[item.key] && <small data-result={resultFor(item.key)}>
                    {resultFor(item.key) === 'moved' ? '✓ In Google Photos Trash'
                      : resultFor(item.key) === 'unconfirmed' ? 'Unconfirmed · Check Google Photos Trash'
                      : resultFor(item.key) === 'skipped' ? `Skipped · ${states[item.key]}` : states[item.key]}
                  </small>}
                  {!working && runKeys.includes(item.key) && resultFor(item.key) === 'pending' && <small>Not processed</small>}
                  {canRetryTrash(attempted[item.key]) && <button type="button" className="btn btn--outline btn--sm cull-trash-retry"
                    disabled={working} onClick={() => startCloud(item.key)} aria-label={`Retry Trash for ${item.filename}`}>Retry</button>}
                </div>
              </li>
            ))}
          </ul>
          {!working && data.items.some(item => !attempted[item.key]) && <button type="submit" className="btn btn--danger" disabled={!selectedCloud.length}>
            Move selected to Trash ({selectedCloud.length})
          </button>}
        </form>
      )}
      {data && !cloud && !recovery && <>
        <ul className="cull-action-list">{data.items.map((item) => (
          <li key={item.id}>
            <label>
              <input type="checkbox" checked={!excluded[item.id]} disabled={working} onChange={(event) => setExcluded({ ...excluded, [item.id]: !event.target.checked })} />
              {item.files.map((file) => file.name).join(' + ')}
              <small>{item.singleton ? 'Check to confirm this is the sole frame.' : `Keep ${item.keepers.join(', ')}`}</small>
            </label>
          </li>
        ))}</ul>
        {!working && <button type="button" className="btn btn--danger" disabled={data.items.every((item) => excluded[item.id])} onClick={startLocal}>Move selected to Trash</button>}
      </>}
      {data && recovery && <>
        {!Object.keys(data).length && <p>This batch has no Trash attempts.</p>}
        <ul className="cull-action-list">{Object.entries(data).map(([id, item]) => (
          <li className="cull-recovery-row" key={id}>
            <strong data-result={resultFor(id)}>{resultFor(id) === 'moved' ? '✓ In macOS Trash' : resultFor(id) === 'restored' ? 'Restored' : 'Check files and Trash'}</strong>
            {item.files.map((file) => <small key={file.original}>{file.original}{file.recoveryError && ` · ${file.recoveryError}`}</small>)}
            {item.error && <small>{item.error}</small>}
            {item.files.some((file) => file.trash && !file.restored) && <>
              <button type="button" className="btn btn--outline btn--sm" disabled={working} onClick={() => restore(id)}>Restore item</button>
              {item.files.some((file) => file.recoveryError) &&
                <button type="button" className="btn btn--outline btn--sm" disabled={working} onClick={() => restore(id, true)}>Restore to another folder</button>}
            </>}
          </li>
        ))}</ul>
        {Object.values(data).some(item => item.files.some(file => file.trash && !file.restored)) && <button type="button" className="btn btn--primary" disabled={working} onClick={() => restore()}>Restore batch</button>}
      </>}
    </Modal>
  );
}
