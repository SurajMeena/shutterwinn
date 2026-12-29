import { standalone } from './browserScan';
import { useState, useLayoutEffect } from 'react';
import './App.css';
import CullWorkspace from './CullWorkspace';
import CullIcon from './CullIcon';

import { inExtension } from './cullApi';

const EXTENSION_ID = 'ijgfobnnkhaahagakelhcipaoaahgcho';

const THEME_KEY = 'shutterwinn-theme';
const THEMES = {
  system: { label: 'System', icon: 'display' },
  light: { label: 'Light', icon: 'sun' },
  dark: { label: 'Dark', icon: 'moon' },
};

function loadTheme() {
  try {
    const saved = window.localStorage.getItem(THEME_KEY);
    if (saved === 'light' || saved === 'dark') return saved;
  } catch {
    // The system preference also works when browser storage is blocked.
  }
  return 'system';
}

function ThemePicker() {
  const [theme, setTheme] = useState(loadTheme);

  useLayoutEffect(() => {
    const root = document.documentElement;
    const device = window.matchMedia?.('(prefers-color-scheme: dark)');
    const apply = () => {
      root.dataset.shutterwinnTheme = theme === 'system' ? (device?.matches ? 'dark' : 'light') : theme;
    };
    apply();
    if (theme === 'system') device?.addEventListener('change', apply);
    return () => {
      if (theme === 'system') device?.removeEventListener('change', apply);
      delete root.dataset.shutterwinnTheme;
    };
  }, [theme]);

  function changeTheme(event) {
    const value = event.target.value;
    setTheme(value);
    try {
      window.localStorage.setItem(THEME_KEY, value);
    } catch {
      // Keep the selection for this tab when browser storage is blocked.
    }
  }

  return <div className="theme-picker">
    <button type="button" className="theme-trigger" popoverTarget="appearance-options"
      aria-label={`Appearance: ${THEMES[theme].label}`}>
      <CullIcon name={THEMES[theme].icon} />
      <span>{THEMES[theme].label}</span>
      <CullIcon name="chevron" />
    </button>
    <div className="theme-popover" id="appearance-options" popover="auto"
      onToggle={(event) => {
        if (event.currentTarget.matches(':popover-open')) {
          event.currentTarget.querySelector('input:checked')?.focus();
        }
      }}>
      <fieldset>
        <legend>Appearance</legend>
        {Object.entries(THEMES).map(([value, option]) => (
          <label className="theme-option" key={value}>
            <input className="sr-only" type="radio" name="appearance" value={value}
              checked={theme === value} onChange={changeTheme} />
            <CullIcon name={option.icon} />
            <span>{option.label}{value === 'system' && <small>Follow device setting</small>}</span>
            {theme === value && <CullIcon name="keep" />}
          </label>
        ))}
      </fieldset>
    </div>
  </div>;
}

export default function App() {
  const params = new URLSearchParams(window.location.search);
  const [duplicates, setDuplicates] = useState(params.get('mode') === 'duplicates');
  const [help, setHelp] = useState(false);

  function navigate(next) {
    setHelp(false);
    if (next === duplicates) return;
    const url = new URL(window.location.href);
    url.searchParams.delete('batch');
    url.searchParams.delete('source');
    url.searchParams.set('mode', next ? 'duplicates' : 'cull');
    window.history.replaceState(null, '', url);
    setDuplicates(next);
  }

  return <div className="app app--culling">
    <a className="skip-link" href="#main">Skip to main content</a>
    <header className="app-header">
      <button type="button" className="brand" onClick={() => navigate(false)}>
        <span className="brand__mark"><img src={`${import.meta.env.BASE_URL}favicon.svg`} alt="" width="34" height="34" /></span>
        <span className="brand__name">ShutterWinn{standalone && ' · Experimental'}</span>
      </button>
      <ThemePicker />
      <nav className="nav" aria-label="Primary">
        <button className="nav__link" aria-current={!duplicates && !help ? 'page' : undefined} onClick={() => navigate(false)}>Cull photos</button>
        <button className="nav__link" aria-current={duplicates && !help ? 'page' : undefined} onClick={() => navigate(true)}>Duplicate Finder</button>
        <button className="nav__link" aria-expanded={help} onClick={() => setHelp(!help)}>How it works</button>
      </nav>
    </header>
    {help && <section className="main about" aria-label="How it works">
      <h1 className="section__title">How it works</h1>
      <p><a href="https://github.com/SurajMeena/shutterwinn" target="_blank" rel="noreferrer">Source code · AGPLv3</a></p>
      <h2>Where your photos go</h2>
      <p>Local folder scans run on your device. ShutterWinn keeps previews and review decisions here. Google Photos imports and Google Trash actions connect to Google.</p>
      {!standalone && <p>The local server runs on your computer. Local AI and Best of me work on your device. ShutterWinn only sends images to an AI provider when you choose OpenAI or Claude, enter its API key and start a scan or similarity preview. Each check can send up to 12 pairs of cropped previews, which may include faces. ShutterWinn keeps your key in memory only.</p>}
      <h2>Choose a source</h2>
      {standalone ? <p>Choose JPEG or PNG files, a folder, or recent photos from your signed-in Google Photos library. This experimental edition scans more slowly than the Python edition. It stores copies and review decisions in this Chrome profile. Use Forget batch to clear them. Face scoring, AI, RAW and Trash require the desktop edition.</p> : <>
      <p>Use a local folder or select photos in Google Photos. For Google Photos, open Chrome and sign in to Google Photos and select Google Photos in ShutterWinn. Follow the setup guide if the extension is missing.</p>
      {inExtension ? <p>Start the local service with <code>bash start.sh</code> before scanning.</p> : <a className="btn btn--outline" href={`${import.meta.env.BASE_URL}shutterwinn-extension.zip`} download>Download extension</a>}
      </>}
      <h2>Compare matches</h2>
      <p>Duplicate Finder starts with near-identical images. Choose Similar shots for bursts or Same scene for wider changes. Only exact byte matches are identical files.</p>
      <h2>Review discards</h2>
      {standalone ? <p>Keep proposes the remaining shots for discard. Review and export your decisions. Originals are never changed.</p> : <p>Choose keepers, check every proposed discard and confirm Trash separately. Google imports save full-size copies in the local work folder. Local Trash is off by default.</p>}
      <button className="btn btn--primary" onClick={() => setHelp(false)}>Back to photos</button>
    </section>}
    <div hidden={help} className="workspace-root">
      <CullWorkspace key={String(duplicates)} duplicates={duplicates} extensionId={EXTENSION_ID} />
    </div>
  </div>;
}
