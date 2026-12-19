import { useEffect, useRef, useState } from 'react';
import { canRetryTrash, cullEndpoint, json, libraryMessages, openLibraryPort, primary, recordTrashProgress, trashJournalLabel } from './cullApi';

function Modal({ title, onClose, children }) {
  const dialog = useRef(null);
  useEffect(() => {
    const node = dialog.current;
    node.showModal();
    return () => node.close();
  }, []);
  return (
    <dialog ref={dialog} className="cull-dialog" aria-label={title} onCancel={onClose}>
      <h2>{title}</h2>
      {children}
      <button type="button" className="btn btn--outline btn--sm" onClick={onClose}>Close</button>
    </dialog>
  );
}

export default function CullActions({ mode, onClose, batch, units, version, extensionId }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [working, setWorking] = useState(false);
  const [excluded, setExcluded] = useState({});
  const [states, setStates] = useState({});
  const [attempted, setAttempted] = useState({});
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
      const port = openLibraryPort(extensionId);
      setMessage('Connecting to the Google Photos account used for this batch…');
      try {
        await libraryMessages(port, { action: retryKey ? 'retryTrashLibrary' : 'trashLibrary', items }, (message) => {
          if (message.type !== 'progress') return;
          setMessage(retryKey ? 'Checking the photo in Google Photos…' : 'Moving the selected photos to Google Photos Trash…');
          const { key, state } = message;
          const label = recordTrashProgress(journal, message);
          setStates((previous) => ({ ...previous, [key]: label }));
          setAttempted({ ...journal });
          setExcluded((previous) => ({ ...previous, [key]: state !== 'skipped' }));
          localStorage.setItem(journalKey, JSON.stringify(journal));
        }, controller.signal);
        setMessage('Google Photos Trash request finished. Check each result below.');
      } catch (failure) {
        setMessage('');
        throw failure;
      }
      setWorking(false);
    });
    operation.current = null;
  }

  return (
    <Modal title={cloud ? 'Review Google Photos Trash' : recovery ? 'macOS Trash and recovery' : 'Review macOS Trash'} onClose={onClose}>
      {error && <p role="alert" className="error-banner">{error}</p>}
      {!data && !error && <p role="status">Loading review…</p>}
      {data && cloud && (
        <form onSubmit={(event) => { event.preventDefault(); startCloud(); }} className="cull-fields">
          <p>Choose which proposed discards to move to Google Photos Trash.</p>
          {message && <p role="status">{message}</p>}
          <ul className="cull-action-list">
            {data.items.map((item) => (
              <li key={item.key}>
                <img crossOrigin="anonymous" alt="" src={cullEndpoint(batch, `/preview/${primary(units.get(item.key)).id}`)} />
                <div className="cull-cloud-item">
                  <label className="cull-cloud-selection">
                    <input type="checkbox" checked={!excluded[item.key]} disabled={working || !!attempted[item.key]}
                      onChange={(event) => setExcluded({ ...excluded, [item.key]: !event.target.checked })} />
                    {item.filename}
                  </label>
                  {states[item.key] && <small>{states[item.key]}</small>}
                  {canRetryTrash(attempted[item.key]) && <button type="button" className="btn btn--outline btn--sm cull-trash-retry"
                    disabled={working} onClick={() => startCloud(item.key)} aria-label={`Retry Trash for ${item.filename}`}>Retry</button>}
                </div>
              </li>
            ))}
          </ul>
          <button type="submit" className="btn btn--danger" disabled={working || !selectedCloud.length}>
            Move selected to Trash ({selectedCloud.length})
          </button>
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
        <button type="button" className="btn btn--danger" disabled={working || data.items.every((item) => excluded[item.id])} onClick={startLocal}>Move selected to Trash</button>
      </>}
      {data && recovery && <>
        {!Object.keys(data).length && <p>This batch has no Trash attempts.</p>}
        <ul className="cull-action-list">{Object.entries(data).map(([id, item]) => (
          <li className="cull-recovery-row" key={id}>
            <strong>{item.state}</strong>
            {item.files.map((file) => <small key={file.original}>{file.original}{file.recoveryError && ` · ${file.recoveryError}`}</small>)}
            {item.error && <small>{item.error}</small>}
            {item.files.some((file) => file.trash && !file.restored) && <>
              <button type="button" className="btn btn--outline btn--sm" disabled={working} onClick={() => restore(id)}>Restore item</button>
              {item.files.some((file) => file.recoveryError) &&
                <button type="button" className="btn btn--outline btn--sm" disabled={working} onClick={() => restore(id, true)}>Restore to another folder</button>}
            </>}
          </li>
        ))}</ul>
        {!!Object.keys(data).length && <button type="button" className="btn btn--primary" disabled={working} onClick={() => restore()}>Restore batch</button>}
      </>}
    </Modal>
  );
}
