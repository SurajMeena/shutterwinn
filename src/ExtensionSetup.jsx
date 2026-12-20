import { useEffect, useState } from 'react';
import { inExtension, openLibraryPort } from './cullApi';
import { standalone } from './browserScan';

export function useExtensionStatus(extensionId) {
  const [state, setState] = useState(inExtension || standalone ? 'ready' : 'checking');
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (inExtension || standalone) return;
    let cancel;
    function check() {
      cancel?.();
      let port;
      let timer;
      let closed = false;
      cancel = () => {
        if (closed) return;
        closed = true;
        clearTimeout(timer);
        port?.disconnect();
      };
      function finish(result) {
        if (closed) return;
        cancel();
        setState(result);
      }
      try {
        port = openLibraryPort(extensionId);
        port.onDisconnect.addListener(() => {
          // Read Chrome's connection error even when there is no receiver.
          void window.chrome.runtime.lastError;
          finish('missing');
        });
        port.onMessage.addListener(message => {
          if (message.type === 'available') finish('ready');
        });
        // Earlier builds accept the library connection but don't reply to probes.
        timer = setTimeout(() => finish('ready'), 1500);
        port.postMessage({ action: 'checkExtension' });
      } catch {
        finish('missing');
      }
    }
    check();
    window.addEventListener('focus', check);
    return () => {
      window.removeEventListener('focus', check);
      cancel?.();
    };
  }, [extensionId, attempt]);

  return [state, () => {
    setState('checking');
    setAttempt(value => value + 1);
  }];
}

export function ExtensionSetup({ checking, retry }) {
  const [checked, setChecked] = useState(false);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!checking) rememberHint();
  }, [checking]);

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
      <li>Turn on <strong>Developer mode</strong>, choose <strong>Load unpacked</strong> and select <code>extension_test</code> inside your ShutterWinn folder.
        <details>
          <summary>Can’t find the folder?</summary>
          <a href={`${import.meta.env.BASE_URL}shutterwinn-extension.zip`} download>Download the extension ZIP</a> and extract it. Select the folder containing <code>manifest.json</code>.
        </details>
      </li>
      <li>Open the ShutterWinn extension, allow Google Photos access if prompted, then return here.</li>
    </ol>
    <button type="button" className="btn btn--primary" disabled={checking}
      onClick={() => { setChecked(true); retry(); }}>{checking ? 'Checking…' : 'Check connection'}</button>
    <div role="status">{checked && !checking && <>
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
