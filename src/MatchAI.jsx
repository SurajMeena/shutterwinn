import { useEffect, useState } from 'react';
import CullIcon from './CullIcon';

const labels = { off: 'Off', local: 'Local AI', claude: 'Claude', openai: 'OpenAI' };

export function useMatchAI(enabled) {
  const [choice, setChoice] = useState('off');
  const [key, setKey] = useState('');
  useEffect(() => {
    if (!enabled) setKey('');
  }, [enabled]);
  const provider = enabled ? choice : 'off';
  const cloud = provider === 'claude' || provider === 'openai';
  function choose(value) {
    setChoice(value);
    setKey('');
  }
  return {
    provider, choose, key, setKey, cloud, label: labels[provider],
    valid: !cloud || /^[!-~]{1,512}$/.test(key.trim()),
    options: { aiReview: provider !== 'off', ...(cloud && { aiProvider: provider, aiKey: key.trim() }) },
  };
}

export function ScanPrivacy({ ai, source, standalone }) {
  const google = source === 'google';
  return <div className="scan-privacy" aria-live="polite" aria-atomic="true">
    <CullIcon name={ai.cloud || google ? 'info' : 'lock'} />
    <div>
      {google && <>Imports connect to Google Photos. </>}
      {ai.cloud ? <>
        <strong>{ai.label} selected.</strong> ShutterWinn sends cropped previews to {ai.label} only if you enter your API key and start the scan.
      </> : <>
        <strong>Analysis stays on your device.</strong>{' '}
        {google ? 'No photos go to an AI provider.' : 'No scan data goes to external servers.'}
        {!standalone && !google && ' Cloud checks require your OpenAI or Claude API key.'}
      </>}
    </div>
  </div>;
}

export default function MatchAI({ ai, disabled, onChange }) {
  return <>
    <label className="scan-mode">Uncertain matches
      <select value={ai.provider} disabled={disabled} onChange={event => {
        ai.choose(event.target.value);
        onChange();
      }}>
        {Object.entries(labels).map(([id, label]) => <option value={id} key={id}>{label}</option>)}
      </select>
    </label>
    {ai.cloud && <div className="match-ai">
      <label>{ai.label} API key
        <input type="password" autoComplete="off" spellCheck={false} disabled={disabled}
          value={ai.key} maxLength={512} placeholder="For this check only"
          onChange={event => { ai.setKey(event.target.value); onChange(); }} />
      </label>
      <p>Starting a scan or preview sends {ai.label} two cropped previews per eligible pair, up to 12 pairs per check. Crops may show faces. API charges may apply. ShutterWinn keeps the key in memory only.</p>
    </div>}
  </>;
}
