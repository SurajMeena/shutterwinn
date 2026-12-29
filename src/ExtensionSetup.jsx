import { useEffect, useRef, useState } from 'react';
import { inExtension, openLibraryPort } from './cullApi';

function checkAccess(extensionId, request) {
  return new Promise(resolve => {
    let port;
    const timer = setTimeout(() => finish('update'), request ? 60000 : 5000);
    function finish(status) {
      clearTimeout(timer);
      resolve(status);
      port?.disconnect();
    }
    try {
      port = openLibraryPort(extensionId);
      port.onDisconnect.addListener(() => {
        void window.chrome.runtime.lastError;
        finish('missing');
      });
      port.onMessage.addListener(message => {
        if (message.type === 'available') {
          finish(message.granted === true ? 'ready' : message.granted === false ? 'permission' : 'update');
        }
      });
      port.postMessage({ action: request ? 'requestImportAccess' : 'checkExtension' });
    } catch {
      finish('missing');
    }
  });
}

export function useExtensionStatus(extensionId) {
  const [state, setState] = useState('checking');
  const sequence = useRef(0);
  const requesting = useRef(false);
  async function check(request = false) {
    if (requesting.current) return false;
    requesting.current = request;
    const id = ++sequence.current;
    if (request) setState('requesting');
    const status = await checkAccess(extensionId, request);
    requesting.current = false;
    if (id !== sequence.current) return false;
    setState(status);
    return status === 'ready';
  }

  useEffect(() => {
    const refresh = () => { void check(); };
    refresh();
    window.addEventListener('focus', refresh);
    return () => {
      sequence.current++;
      window.removeEventListener('focus', refresh);
    };
  }, [extensionId]);
  return [state, check];
}

export function ImportAccess({ connection, check }) {
  const [attempted, setAttempted] = useState(false);
  if (connection === 'checking') return <p role="status">Checking Google Photos access…</p>;
  if (connection === 'update' || (inExtension && connection === 'missing')) {
    return <section className="extension-setup">
      <h2>Reload the ShutterWinn extension</h2>
      <p>Open chrome://extensions and reload the extension from your latest ShutterWinn download. Then refresh this page.</p>
    </section>;
  }
  if (connection === 'missing') return <ExtensionSetup retry={check} />;
  const pending = connection === 'requesting';
  return <section className="extension-setup">
    <h2>Allow Google Photos access</h2>
    <p>ShutterWinn needs access to your library and Google’s download sites to import full-size photos. You’ll choose what to import next.</p>
    <button type="button" className="btn btn--primary" disabled={pending}
      onClick={() => { setAttempted(true); void check(true); }}>
      {pending ? 'Waiting for Chrome…' : 'Enable Google Photos access'}
    </button>
    {attempted && !pending && <p role="status">Access wasn’t granted. Try again or open the ShutterWinn extension in Chrome and enable Google Photos access there.</p>}
  </section>;
}

function ExtensionSetup({ retry }) {
  const [checked, setChecked] = useState(false);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    rememberHint();
  }, []);

  async function copyAddress() {
    try {
      await navigator.clipboard.writeText('chrome://extensions');
      setCopied(true);
    } catch {
      const range = document.createRange();
      range.selectNodeContents(document.getElementById('extensions-address'));
      window.getSelection().removeAllRanges();
      window.getSelection().addRange(range);
    }
  }
  return <section className="extension-setup" aria-labelledby="extension-title">
    <h2 id="extension-title">Connect Google Photos</h2>
    <p>ShutterWinn uses a Chrome extension to import photos from your signed-in account.</p>
    <ol>
      <li>Paste this address into a new Chrome tab
        <div className="extension-address">
          <code id="extensions-address">chrome://extensions</code>
          <button type="button" onClick={copyAddress}>{copied ? 'Copied' : 'Copy'}</button>
        </div>
      </li>
      <li>Turn on <strong>Developer mode</strong>, choose <strong>Load unpacked</strong> and select <code>shutterwinn-extension</code> inside your ShutterWinn folder.
        <details>
          <summary>Can’t find the folder?</summary>
          <a href={`${import.meta.env.BASE_URL}shutterwinn-extension.zip`} download>Download the extension ZIP</a> and extract it. Select the folder containing <code>manifest.json</code>.
        </details>
      </li>
      <li>Open the ShutterWinn extension, allow Google Photos access if prompted, then return here.</li>
    </ol>
    <button type="button" className="btn btn--primary"
      onClick={async () => { await retry(); setChecked(true); }}>Check connection</button>
    <div role="status">{checked && <>
      Extension not detected. Check that it’s enabled in this Chrome profile, then{' '}
      <button type="button" onClick={() => {
        const url = new URL(window.location.href);
        url.searchParams.set('source', 'google');
        window.location.replace(url);
      }}>reload this page</button>.
    </>}</div>
  </section>;
}

const hintKey = 'shutterwinn-extension-hint-seen';

function rememberHint() {
  try { localStorage.setItem(hintKey, 'yes'); } catch { /* Storage unavailable */ }
}

export function ExtensionHint({ onSetup }) {
  const [hidden, setHidden] = useState(() => {
    try { return localStorage.getItem(hintKey) === 'yes'; } catch { return false; }
  });
  function dismiss() {
    setHidden(true);
    rememberHint();
  }
  if (hidden) return null;
  return <div className="extension-hint">
    <button type="button" onClick={() => { dismiss(); onSetup(); }}>Set up Google Photos in Chrome →</button>
    <button type="button" aria-label="Dismiss setup tip" onClick={dismiss}>×</button>
  </div>;
}
