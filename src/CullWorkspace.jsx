import { ExtensionHint, ImportAccess, useExtensionStatus } from './ExtensionSetup';
import { standalone, forgetReview, scanInBrowser, releaseImages } from './browserScan';
import { recentPhotos } from './cullApi';
import KeeperSample from './KeeperSample';
import { useEffect, useRef, useState } from 'react';
import MatchAI, { ScanPrivacy, useMatchAI } from './MatchAI';
import SmartPicks, { useSmartPicks } from './SmartPicks';
import { pickReason } from './pickRanking';
import PhotoCard from './PhotoCard';
import CullActions from './CullActions';
import CompareViewer from './CompareViewer';
import CullIcon, { CullIconButton } from './CullIcon';
import { cullEndpoint, download, fileSize, json, primary, startLibraryImport } from './cullApi';
import SimilarityReview, { PRESETS } from './SimilarityReview';
import './CullWorkspace.css';

const MAX_DETAIL_PANES = 4;
const MAX_PACKET_FRAMES = 4;
const CHOICES = { keep: 'Keep', discard: 'Propose discard', flag: 'Flag' };
const AI_GROUP = 'AI suggestions';
const NO_AUTO_SUGGESTION = new Set([AI_GROUP, 'Same scene suggestions', 'Grouped by you']);
const REVIEW_FILTERS = [
  ['all', 'Any review status'],
  ['pending', 'Has unreviewed photos'],
  ['new', 'Not started'],
  ['partial', 'Partly reviewed'],
  ['complete', 'Fully reviewed'],
  ['flagged', 'Flagged by you'],
];
const REVIEW_STATUS = { keep: 'Reviewed · Marked Keep', discard: 'Reviewed · Proposed for discard', flag: 'Reviewed · Flagged for follow-up' };
const within = (value, min = 0, max = 1) => Math.max(min, Math.min(max, value));
const ARROWS = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };

function newBatchFromLocation() {
  const id = new URLSearchParams(window.location.search).get('batch');
  return /^[a-f0-9]{32}$/.test(id || '') ? id : '';
}

const batchDate = new Intl.DateTimeFormat(undefined, {
  day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit',
});
const batchStatus = { picking: 'Selection pending', importing: 'Importing', running: 'Analyzing',
  interrupted: 'Interrupted', cancelled: 'Cancelled', error: 'Needs attention' };

function batchLabel(batch) {
  const date = batch.created && new Date(batch.created);
  const count = batch.count;
  return [batch.label, batch.rankOnly ? 'Sorted by quality' : '',
    Number.isInteger(count) ? `${count} ${count === 1 ? 'photo' : 'photos'}` : batchStatus[batch.status],
    date && Number.isFinite(date.getTime()) ? batchDate.format(date) : ''].filter(Boolean).join(' · ');
}

const detailScore = new Intl.NumberFormat(undefined, { maximumFractionDigits: 3 });
const resolution = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });

const PORTRAIT_REASONS = {
  openEyes: 'more open eyes',
  faceDetail: 'sharper eye detail',
  framing: 'more room around the faces',
};

const percent = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });
const reasonList = new Intl.ListFormat(undefined, { style: 'long', type: 'conjunction' });

function validQuality(photo) {
  const q = photo?.quality;
  return q && q.version >= 2 && ['sharpness', 'sharpnessCenter', 'noise', 'shadowClip', 'highlightClip', 'dynamicRange']
    .every((key) => Number.isFinite(q[key])) && photo.size?.length === 2;
}

function compareQualityJS(photo, alternative) {
  const wq = photo.quality;
  const oq = alternative.quality;
  const wnf = 1 + 0.5 * Math.max(0, wq.noise - 1) ** 2;
  const onf = 1 + 0.5 * Math.max(0, oq.noise - 1) ** 2;
  const score = (file, nf) => {
    const q = file.quality;
    const sharp = Math.log1p(0.55 * (q.sharpnessCenter / nf) + 0.45 * (q.sharpness / nf));
    const res = Math.log1p((file.size[0] * file.size[1]) / 1000000);
    const clip = Math.min(1, 2.5 * Math.max(0, q.highlightClip - 0.01) + 1.5 * Math.max(0, q.shadowClip - 0.03));
    return 0.45 * sharp + 0.22 * res + 0.20 * (-clip + 0.002 * Math.min(200, q.dynamicRange)) + 0.13 * -Math.max(0, q.noise - 0.8);
  };
  const delta = score(photo, wnf) - score(alternative, onf);
  const margin = Math.abs(delta) < 0.01 ? 'tied' : Math.abs(delta) < 0.06 ? 'slight' : 'clear';
  const reasons = [];
  const wc = wq.sharpnessCenter / wnf;
  const oc = oq.sharpnessCenter / onf;
  const wa = wq.sharpness / wnf;
  const oa = oq.sharpness / onf;
  const centerRatio = oc > 0 ? (wc - oc) / oc : wc > 0 ? 1 : 0;
  const allRatio = oa > 0 ? (wa - oa) / oa : wa > 0 ? 1 : 0;
  const useCenter = Math.abs(centerRatio) >= Math.abs(allRatio) && Math.abs(centerRatio) >= 0.05;
  const ratio = useCenter ? centerRatio : allRatio;
  const label = useCenter ? 'center detail' : 'overall sharpness';
  if (ratio >= 0.05) reasons.push({ key: 'sharpness', better: true, summary: `${Math.min(999, Math.round(ratio * 100))}% sharper ${label}` });
  else if (ratio <= -0.05) reasons.push({ key: 'sharpness', better: false, summary: `${Math.min(99, Math.round(-ratio * 100))}% softer ${label}` });
  const hiDiff = oq.highlightClip - wq.highlightClip;
  if (hiDiff >= 0.015) reasons.push({ key: 'clipping', better: true, summary: `less highlight clipping (${percent.format(wq.highlightClip * 100)}% vs ${percent.format(oq.highlightClip * 100)}%)` });
  else if (hiDiff <= -0.015) reasons.push({ key: 'clipping', better: false, summary: `more highlight clipping (${percent.format(wq.highlightClip * 100)}% vs ${percent.format(oq.highlightClip * 100)}%)` });
  const shDiff = oq.shadowClip - wq.shadowClip;
  if (shDiff >= 0.03) reasons.push({ key: 'clipping', better: true, summary: `less shadow clipping (${percent.format(wq.shadowClip * 100)}% vs ${percent.format(oq.shadowClip * 100)}%)` });
  else if (shDiff <= -0.03) reasons.push({ key: 'clipping', better: false, summary: `more shadow clipping (${percent.format(wq.shadowClip * 100)}% vs ${percent.format(oq.shadowClip * 100)}%)` });
  const wPx = photo.size[0] * photo.size[1];
  const oPx = alternative.size[0] * alternative.size[1];
  if (oPx > 0) {
    const pxRatio = (wPx - oPx) / oPx;
    if (pxRatio >= 0.15) reasons.push({ key: 'resolution', better: true, summary: `higher resolution (${resolution.format(wPx / 1000000)} vs ${resolution.format(oPx / 1000000)} MP)` });
    else if (pxRatio <= -0.15) reasons.push({ key: 'resolution', better: false, summary: `lower resolution (${resolution.format(wPx / 1000000)} vs ${resolution.format(oPx / 1000000)} MP)` });
  }
  const noiseDiff = oq.noise - wq.noise;
  if (Math.max(wq.noise, oq.noise) >= 1.2 && Math.abs(noiseDiff) >= 0.5) {
    reasons.push(noiseDiff > 0
      ? { key: 'noise', better: true, summary: `cleaner, less noise (${detailScore.format(wq.noise)} vs ${detailScore.format(oq.noise)})` }
      : { key: 'noise', better: false, summary: `noisier (${detailScore.format(wq.noise)} vs ${detailScore.format(oq.noise)})` });
  }
  return { margin, reasons };
}

function formatQualityEvidence(margin, reasons, name) {
  const wins = reasons.filter((item) => item.better).map((item) => item.summary).slice(0, 3);
  const tradeoffs = reasons.filter((item) => !item.better).map((item) => item.summary).slice(0, 2);
  if (margin === 'tied' && !wins.length && !tradeoffs.length) {
    return `Virtually tied with ${name} on sharpness, exposure, resolution, and noise — compare side by side.`;
  }
  const lead = margin === 'tied'
    ? `Virtually tied with ${name} (close call)`
    : margin === 'slight'
      ? `Slightly ahead of ${name} (close call)`
      : `Ahead of ${name}`;
  const parts = [];
  if (wins.length) parts.push(`${lead}: ${reasonList.format(wins)}`);
  else parts.push(lead);
  const tail = tradeoffs.length ? `; trade-off: ${reasonList.format(tradeoffs)}` : '';
  return `${parts.join('')}${tail}.`;
}

function explainKeeper(group, photo, alternative) {
  if (group.type === 'Exact byte matches') {
    return 'The files in this group have identical bytes. The suggested copy has the same image quality as the others.';
  }
  if (!alternative) {
    return 'All remaining photos fit the number of keepers you chose.';
  }

  const name = alternative.name;
  const tied = `This photo and ${name} tied on the measurements used for ranking. This one appears first in the review order.`;
  if (group.keeperRanking === 'facet' || group.reason?.includes('Local Facet sharpness and exposure inform the ranking.')) {
    const sharpness = photo.facet?.sharpness;
    const exposure = photo.facet?.exposure;
    const otherSharpness = alternative.facet?.sharpness;
    const otherExposure = alternative.facet?.exposure;
    if (![sharpness, exposure, otherSharpness, otherExposure].every(Number.isFinite)) {
      return 'The sharpness and exposure measurements for this comparison are unavailable.';
    }
    const sharpnessGain = .75 * (sharpness - otherSharpness);
    const exposureGain = .25 * (exposure - otherExposure);
    if (Math.abs(sharpnessGain + exposureGain) < 1e-10) return tied;
    if (sharpnessGain + exposureGain < 0) return 'Suggested based on the saved review order.';
    if (sharpnessGain > 0 && exposureGain > 0) return `Higher estimated sharpness and exposure scores than ${name}.`;
    if (sharpnessGain > 0) return exposureGain < 0
      ? `Higher estimated sharpness than ${name}. That outweighed its lower exposure score.`
      : `Higher estimated sharpness than ${name}, with the same exposure score.`;
    return sharpnessGain < 0
      ? `A higher exposure score than ${name} outweighed its lower estimated sharpness.`
      : `A higher exposure score than ${name}, with the same estimated sharpness.`;
  }

  if (validQuality(photo) && validQuality(alternative)) {
    const { margin, reasons } = compareQualityJS(photo, alternative);
    return formatQualityEvidence(margin, reasons, name);
  }

  if (![photo.focus, alternative.focus].every(Number.isFinite)) {
    return 'The image detail measurements for this comparison are unavailable.';
  }
  const [width, height] = photo.size || [];
  const [otherWidth, otherHeight] = alternative.size || [];
  const pixels = width * height;
  const otherPixels = otherWidth * otherHeight;
  const notes = [];
  if (Number.isFinite(pixels) && Number.isFinite(otherPixels) && otherPixels > 0) {
    const pxRatio = (pixels - otherPixels) / otherPixels;
    if (Math.abs(pxRatio) >= 0.15) {
      const size = resolution.format(pixels / 1000000);
      const otherSize = resolution.format(otherPixels / 1000000);
      notes.push(pxRatio > 0 ? `higher resolution (${size} vs ${otherSize} MP)` : `lower resolution (${size} vs ${otherSize} MP)`);
    }
  }
  if (Number.isFinite(photo.clipping) && Number.isFinite(alternative.clipping)) {
    const clipDiff = alternative.clipping - photo.clipping;
    if (Math.abs(clipDiff) >= 0.02) {
      notes.push(clipDiff > 0
        ? `less clipping (${percent.format(photo.clipping * 100)}% vs ${percent.format(alternative.clipping * 100)}%)`
        : `more clipping (${percent.format(photo.clipping * 100)}% vs ${percent.format(alternative.clipping * 100)}%)`);
    }
  }
  const suffix = notes.length ? `; ${reasonList.format(notes)}` : '';
  if (photo.focus > alternative.focus) {
    const pct = alternative.focus > 0 ? Math.round(((photo.focus - alternative.focus) / alternative.focus) * 100) : null;
    if (pct !== null && pct < 5) {
      return `Nearly tied on edge sharpness with ${name} (+${pct}%)${suffix} — compare side by side.`;
    }
    const gap = pct !== null ? `+${pct}% ` : '';
    return `Higher edge sharpness than ${name} (${gap}edge score: ${detailScore.format(photo.focus)} vs ${detailScore.format(alternative.focus)})${suffix}.`;
  }
  if (photo.focus === alternative.focus && pixels > otherPixels) {
    const size = resolution.format(pixels / 1000000);
    const otherSize = resolution.format(otherPixels / 1000000);
    const comparison = size === otherSize ? `${width} × ${height} vs ${otherWidth} × ${otherHeight}` : `${size} vs ${otherSize} MP`;
    return `Tied on edge sharpness with ${name}, with higher resolution (${comparison}).`;
  }
  if (photo.focus === alternative.focus && pixels === otherPixels) return tied;
  return 'Suggested based on the saved review order.';
}

const scanStages = {
  selection: ['selection', 'Select photos in Google Photos', 'Check photos in your Google Photos tab, then click Import to return to ShutterWinn.'],
  listing: ['selection', 'Finding matching photos', 'Scanning your signed-in Google Photos library for matching items.'],
  download: ['download', 'Importing full-size photos', 'ShutterWinn downloads several selected photos at a time. Review opens when analysis finishes.', 'photos downloaded'],
  inventory: ['inspect', 'Finding photos to inspect', 'Collecting the supported files in this batch.'],
  inspect: ['inspect', 'Checking each photo', 'Checking for identical files, creating previews, and measuring image quality.', 'files inspected'],
  organize: ['inspect', 'Organizing files for review', 'Checking which files belong together, such as RAW and JPEG pairs.'],
  compare: ['compare', 'Comparing photos for matches', 'Checking for duplicates, bursts, and different zooms of the same scene.', 'pairs checked'],
  rank: ['compare', 'Sorting photos by quality', 'Ordering the set by estimated detail and resolution.'],
  group: ['prepare', 'Building review groups', 'Putting exact matches, similar photos, and possible matches into groups.'],
  'ai-screen': ['prepare', 'Checking doubtful matches', 'Looking for overlapping parts of the same scene in photos the first pass left ungrouped.', 'candidate pairs checked'],
  'ai-model': ['prepare', 'Comparing uncertain matches with AI', 'The selected model compares overlapping regions and suggests groups for you to verify.', 'candidate pairs scored'],
  faces: ['prepare', 'Checking faces and quality', 'Loading the local face and quality models.', 'photos checked'],
  suggest: ['prepare', 'Ranking keeper candidates', 'Using the available quality measurements to order photos for review.', 'groups ranked'],
  review: ['prepare', 'Saving your review', 'Saving the review groups and keeper suggestions.'],
};

const basePrepareSteps = [
  ['group', 'Group matches'],
  ['faces', 'Check faces and quality'],
  ['suggest', 'Rank keepers'],
  ['review', 'Save review'],
];

function ScanProgress({ result, onCancel, onFinishImport }) {
  const importing = ['importing', 'receiving'].includes(result.status);
  const stage = result.stage || (importing ? 'selection' : 'inspect');
  const [active, title, description, unit] = scanStages[stage] || scanStages.inventory;
  const prepareSteps = result.aiReview
    ? [basePrepareSteps[0], ['ai-screen', 'Check doubtful matches with AI'], ...basePrepareSteps.slice(1)]
    : basePrepareSteps;
  const prepareStage = stage === 'ai-model' ? 'ai-screen' : stage;
  const prepareIndex = prepareSteps.findIndex(([key]) => key === prepareStage);
  const pickerDownload = result.status === 'receiving' && stage === 'download';
  const skipped = result.skipped || 0;
  const scoring = stage === 'faces' && result.phase === 'scoring';
  const steps = [
    ...(importing || result.cloud ? [['selection', 'Select photos'], ['download', 'Import originals']] : []),
    ['inspect', 'Inspect photos'],
    ['compare', result.rankOnly ? 'Sort by quality' : 'Compare photos'],
    ['prepare', 'Prepare review'],
  ];
  const current = steps.findIndex(([key]) => key === active);
  const counted = unit && result.total > 0 && (stage !== 'faces' || scoring);
  return <section className="status-card cull-scan" aria-label="Scan progress">
    <ol className="cull-scan-steps" aria-label="Scan steps">
      {steps.map(([key, label], index) => (
        <li key={key} aria-current={index === current ? 'step' : undefined} className={index < current ? 'is-complete' : undefined}>
          <span className="cull-scan-marker" aria-hidden="true">{index < current ? '✓' : ''}</span>
          <div>{label}{index < current && <span className="sr-only"> completed</span>}
            {key === 'prepare' && prepareIndex >= 0 && <ol className="cull-prepare-steps" aria-label="Prepare review steps">
              {prepareSteps.map(([step, label], stepIndex) => {
                const skipped = step === 'faces' && result.faceAnalysis === false;
                return <li key={step} aria-current={stepIndex === prepareIndex ? 'step' : undefined}
                  className={stepIndex < prepareIndex && !skipped ? 'is-complete' : undefined}>
                  <span className="cull-prepare-marker" aria-hidden="true" />
                  <span>{label}{skipped && ' · Skipped'}</span>
                </li>;
              })}
            </ol>}
          </div>
        </li>
      ))}
    </ol>
    <div className="cull-scan-detail">
      <div role="status">
        <h2 className="status-card__title">{title}</h2>
        <p className="status-card__sub">{scoring ? 'Checking visible faces, sharpness, exposure, and composition in selected previews.' : description}</p>
      </div>
      {counted && <div className="cull-scan-count">
        <span>{result.done.toLocaleString()} of {result.total.toLocaleString()} {pickerDownload ? 'photos imported' : unit}</span>
        <progress value={pickerDownload ? result.done + skipped : result.done} max={result.total}
          aria-label={pickerDownload ? 'Selected items processed' : unit} />
      </div>}
      {stage === 'download' && skipped > 0 && <p className="cull-scan-extra">
        {result.skipped} {result.skipped === 1 ? 'selection skipped' : 'selections skipped'}
      </p>}
      {stage === 'faces' && !scoring && (result.total || result.candidates) > 0 && <p className="cull-scan-extra">
        {result.total || result.candidates} {(result.total || result.candidates) === 1 ? 'preview queued' : 'previews queued'}
      </p>}
      {onCancel && <button type="button" className="btn btn--outline" onClick={onCancel}>
        {importing ? 'Cancel import' : 'Cancel scan'}
      </button>}
      {onFinishImport && <button type="button" className="btn btn--primary" onClick={onFinishImport}>Analyze imported photos</button>}
    </div>
  </section>;
}

function localDateInput(date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

const CURRENT_YEAR = new Date().getFullYear();
const YEAR_OPTIONS = Array.from({ length: Math.max(1, CURRENT_YEAR - 2004) }, (_, index) => CURRENT_YEAR - index);

function BatchSetup({ extensionId, duplicates, batches, busy, onCreate, onOpen, onError }) {
  const [source, setSource] = useState(() => {
    const google = duplicates || new URLSearchParams(window.location.search).get('source') === 'google';
    return google && !standalone ? 'google' : 'local';
  });
  const [connection, checkAccess] = useExtensionStatus(extensionId);
  const needsSetup = source === 'google' && connection !== 'ready';
  const [scope, setScope] = useState('select');
  const [year, setYear] = useState(CURRENT_YEAR);
  const [fromDate, setFromDate] = useState(() => localDateInput(new Date(Date.now() - 30 * 86400000)));
  const [toDate, setToDate] = useState(() => localDateInput(new Date()));
  const [folder, setFolder] = useState('');
  const [rankOnly, setRankOnly] = useState(false);
  const [similarity, setSimilarity] = useState(duplicates ? 'near-identical' : 'similar-shots');
  const adjusted = useRef(duplicates);
  const [chosen, setChosen] = useState([]);
  const fileInput = useRef(null);
  const folderInput = useRef(null);
  const showAi = !standalone && !rankOnly && similarity !== 'near-identical';
  const ai = useMatchAI(showAi);
  const aiReview = ai.options.aiReview;
  const localAI = ai.provider === 'local';

  useEffect(() => {
    let active = true;
    json('/api/cull/similarity-settings').then((settings) => {
      if (active && !adjusted.current && PRESETS[settings.preset]) {
        setSimilarity(settings.preset);
        ai.choose(settings.aiReview === true ? 'local' : 'off');
      }
    }).catch(() => {});
    return () => { active = false; };
  }, []);

  const [choosing, setChoosing] = useState(false);
  async function choose() {
    setChoosing(true);
    onError('');
    try {
      const { path } = await json('/api/pick', { prompt: 'Choose a folder of photos to cull' });
      if (path) setFolder(path);
    } catch (error) { onError(error.message); }
    finally { setChoosing(false); }
  }

  async function submit(event) {
    event.preventDefault();
    if (needsSetup || !ai.valid) return;
    const form = new FormData(event.currentTarget);
    const directory = folder.trim().replace(/\/$/, '') || '/';
    const files = String(form.get('files') || '').split('\n').map((line) => line.trim()).filter(Boolean)
      .map((line) => /^(?:\/|[a-z]:[\\/])/i.test(line) ? line : `${directory.replace(/\/$/, '')}/${line}`);
    const options = { type: source, rankOnly, similarity, ...ai.options, aiModel: localAI ? String(form.get('aiModel')).trim() : '' };
    if (source === 'google' && !await checkAccess()) return;
    if (standalone) {
      const files = chosen.filter(file => form.has('recursive') || file.webkitRelativePath.split('/').length <= 2);
      onCreate({ ...options, files, limit: Number(form.get('limit')), label: files[0]?.webkitRelativePath.split('/')[0] || files[0]?.name });
    } else if (source === 'google') {
      if (scope === 'range' && (!fromDate || !toDate || fromDate > toDate)) {
        onError('Choose a valid date range where the start date is on or before the end date.');
        return;
      }
      onCreate({
        ...options,
        scope,
        ...(scope === 'year' && { year }),
        ...(scope === 'range' && { from: fromDate, to: toDate }),
      });
    } else onCreate({ ...options, folder: folder.trim(), files, recursive: form.has('recursive') });
  }

  const googleSubmitLabel = {
    select: 'Select photos in Google Photos',
    year: `Scan ${year}`,
    range: 'Scan date range',
  }[scope];

  const googleHint = {
    select: 'Choose photos from your timeline, albums or search. Click Import in the ShutterWinn bar to return here.',
    year: `Scans up to 500 photos from ${year}.`,
    range: 'Scans up to 500 photos in this date range.',
  }[scope];

  return (
    <div className="studio">
      <div className="cull-setup intro">
      <h1>{duplicates ? 'Duplicate Finder' : 'Cull photos'}</h1>
      <p>{duplicates ? 'Find exact copies and close matches. Compare each group before choosing what to keep.' : 'Group similar shots, compare them side by side, and choose your keepers.'}</p>
      <form className="cull-setup-form" aria-label="Choose photos" onSubmit={submit}>
        <div className="cull-setup-source">
          <div className="sources" role="group" aria-label="Photo source">
            <button type="button" aria-pressed={source === 'local'} onClick={() => setSource('local')}>
              <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><path d="M2 7V5a2 2 0 0 1 2-2h5l3 3h8a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V7Zm0 2h20"/></svg>
              Local folder
            </button>
            <button type="button" aria-pressed={source === 'google'} onClick={() => setSource('google')}>
              <svg width="19" height="19" viewBox="0 0 24 24">{['#ea4335','#4285f4','#34a853','#fbbc04'].map((color,i) => <path key={color} fill={color} transform={`rotate(${90*i} 12 12)`} d="M12 0a6 6 0 0 1 0 12Z"/>)}</svg>
              Google Photos
            </button>
          </div>
          <ScanPrivacy ai={ai} source={source} standalone={standalone} />
          {source === 'local' && connection === 'missing' && <ExtensionHint onSetup={() => setSource('google')} />}
          {needsSetup ? <ImportAccess connection={connection} check={checkAccess} /> : standalone ? <>
            {source === 'local' ? <div>
              <input hidden style={{display:'none'}} ref={fileInput} type="file" multiple accept="image/jpeg,image/png"
                onChange={event => setChosen(Array.from(event.target.files))} />
              <input hidden style={{display:'none'}} ref={folderInput} type="file" webkitdirectory="" multiple
                onChange={event => setChosen(Array.from(event.target.files).filter(file => /\.(jpe?g|png|heic|heif|dng|cr3|nef|arw)$/i.test(file.name)))} />
              <div className="cull-inline">
                <button type="button" className="btn btn--outline" onClick={() => fileInput.current.click()}>Choose photos</button>
                <button type="button" className="btn btn--outline" onClick={() => folderInput.current.click()}>Choose folder</button>
              </div>
              <p style={{marginTop:10}} className="cull-setup-hint">{chosen.length ? chosen.length + ' files selected' : 'Choose up to 500 JPEG or PNG photos.'}</p>
            </div> : <label>Recent photos to import
              <input type="number" name="limit" min="1" max="500" defaultValue="20" required />
              <small>Uses your signed-in Google Photos library. Open it in Chrome first.</small>
            </label>}
            <p className="cull-setup-hint">Scans are slower than in the Python edition. Copies and decisions stay in this browser. No face scoring, AI or Trash.</p>
          </> : source === 'local' ? <div className="cull-folder-field">
            <label htmlFor="cull-folder">Folder path</label>
            <div className="cull-inline">
              <input id="cull-folder" value={folder} onChange={(event) => setFolder(event.target.value)} required placeholder="Choose a folder or paste its path" />
              <button type="button" className="btn btn--outline" onClick={choose} disabled={choosing}>{choosing ? 'Choosing…' : 'Choose folder'}</button>
            </div>
          </div> : <div className="cull-google-scope">
            {scope === 'year' && <label>Year
              <select value={year} onChange={(event) => setYear(Number(event.target.value))}>
                {YEAR_OPTIONS.map((value) => <option key={value} value={value}>{value}</option>)}
              </select>
            </label>}
            {scope === 'range' && <div className="cull-date-range">
              <label>From
                <input type="date" value={fromDate} max={toDate || undefined} onChange={(event) => setFromDate(event.target.value)} required />
              </label>
              <label>To
                <input type="date" value={toDate} min={fromDate || undefined} onChange={(event) => setToDate(event.target.value)} required />
              </label>
            </div>}
            <p className="cull-setup-hint">{googleHint}</p>
          </div>}
        </div>
        {!needsSetup && <>
        <details className="cull-setup-options">
          <summary>
            <CullIcon name="chevron" />
            <span>Scan options <small>{rankOnly ? 'Sort by quality' : PRESETS[similarity][0]}{aiReview && ' · ' + ai.label}</small></span>
          </summary>
          <div className="cull-setup-settings">
            <label className="scan-mode">Scan mode
              <select value={rankOnly ? 'quality' : similarity} onChange={({ target }) => {
                adjusted.current = true;
                setRankOnly(target.value === 'quality');
                if (target.value !== 'quality') setSimilarity(target.value);
              }}>
                <optgroup label="Group by similarity">
                  {Object.entries(PRESETS).map(([key, [label]]) => <option key={key} value={key}>{label}</option>)}
                </optgroup>
                <option value="quality">Sort by quality</option>
              </select>
            </label>
            {showAi && <MatchAI ai={ai} disabled={busy} onChange={() => { adjusted.current = true; }} />}
            {source === 'local' && <label className="cull-check">Include subfolders
              <input type="checkbox" name="recursive" defaultChecked />
            </label>}
            {!standalone && (localAI || source === 'local') && <details className="scan-advanced">
              <summary>Advanced <CullIcon name="chevron" /></summary>
              {localAI && <label>Local model folder <input name="aiModel" placeholder="Optional DINOv2 checkpoint" /></label>}
              {source === 'local' && <label>Specific files <textarea name="files" rows="2" placeholder="One path per line" /></label>}
            </details>}
          </div>
        </details>
        <button type="submit" className="btn btn--primary" disabled={busy || !ai.valid || (standalone && source === 'local' && !chosen.length)}>{busy ? 'Preparing…' : source === 'google' ? (standalone ? 'Import recent photos' : googleSubmitLabel) : 'Analyze photos'}</button>
        {source === 'google' && !standalone && <div className="google-alternatives" role="group" aria-label="Other ways to choose photos">
          {scope !== 'select' && <button type="button" onClick={() => setScope('select')}>Choose manually</button>}
          {scope !== 'year' && <button type="button" onClick={() => setScope('year')}>By year</button>}
          {scope !== 'range' && <button type="button" onClick={() => setScope('range')}>Date range</button>}
        </div>}
        </>}
      </form>
      {batches.length > 0 && <div className="cull-history">
        <label>Saved batches <select value="" onChange={(event) => onOpen(event.target.value)}>
          <option value="" disabled>Open a saved batch</option>
          {batches.map((batch) => <option key={batch.id} value={batch.id}>{batchLabel(batch)}</option>)}
        </select></label>
      </div>}
    </div>
    <KeeperSample />
    </div>
  );
}

function ReviewSettings({ className, children }) {
  const ref = useRef(null);
  useEffect(() => {
    const panel = ref.current;
    function outside(event) {
      if (panel.open && !panel.contains(event.target)) panel.open = false;
    }
    function escape(event) {
      if (!panel.open || event.key !== 'Escape' || document.querySelector('dialog[open]')) return;
      panel.querySelector('summary').focus();
      panel.open = false;
    }
    document.addEventListener('click', outside, true);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('click', outside, true);
      document.removeEventListener('keydown', escape);
    };
  }, []);
  return <details ref={ref} className={className}>{children}</details>;
}

function ComparePanel({ batch, unit, decision, decisions, keeperReason, insight, single, native, point, onPoint, shift, onShift, onDecision, onChange, canRemove, onRemove, onExpand, browseOnly }) {
  const [member, setMember] = useState(unit.primary);
  const file = unit.files.find((item) => item.id === member) || primary(unit);
  const preview = cullEndpoint(batch, `/preview/${file.id}`);
  const [x, y] = point;
  const source = native ? cullEndpoint(batch, `/crop/${file.id}?x=${x}&y=${y}`) : preview;
  const [missing, setMissing] = useState('');
  const drag = useRef(null);
  const note = decisions.notes?.[unit.id] || '';
  const showingCrop = native && missing !== source;
  const browsePhoto = single && !native;
  const [width, height] = file.previewSize || file.size;
  const aspect = width > 0 && height > 0 ? width / height : 1;

  function imageBounds(button) {
    const image = button.querySelector('img');
    const box = image.getBoundingClientRect();
    const scale = Math.min(box.width / image.naturalWidth, box.height / image.naturalHeight);
    if (!Number.isFinite(scale) || !scale) return null;
    const width = image.naturalWidth * scale;
    const height = image.naturalHeight * scale;
    return { width, height, left: box.left + (box.width - width) / 2, top: box.top + (box.height - height) / 2 };
  }

  function startPan(event) {
    if (browsePhoto || event.button !== 0 || !event.isPrimary) return;
    const bounds = imageBounds(event.currentTarget);
    if (!bounds) return;
    drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, ...bounds };
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function movePan(event) {
    const start = drag.current;
    if (start?.id !== event.pointerId) return;
    const dx = event.clientX - start.x;
    const dy = event.clientY - start.y;
    if (Math.hypot(dx, dy) > 4) {
      start.moved = true;
      onShift([within(100 * dx / start.width, -25, 25), within(100 * dy / start.height, -25, 25)]);
    }
  }

  function cropFraction(axis) {
    return Math.min(1, 768 / file.size[axis]);
  }

  function panPoint(origin, delta) {
    return origin.map((value, axis) => {
      const fraction = cropFraction(axis);
      const center = within(value, fraction / 2, 1 - fraction / 2);
      return within(center + delta[axis] * fraction, fraction / 2, 1 - fraction / 2);
    });
  }

  function endPan(event) {
    const start = drag.current;
    if (start?.id !== event.pointerId) return;
    drag.current = null;
    onShift(null);
    const click = [within((start.x - start.left) / start.width), within((start.y - start.top) / start.height)];
    if (start.moved) {
      onPoint(panPoint(showingCrop ? point : click, [(start.x - event.clientX) / start.width, (start.y - event.clientY) / start.height]));
    } else {
      onPoint(showingCrop ? panPoint(point, click.map((value) => value - .5)) : click);
    }
  }

  function cancelPan() {
    if (!drag.current) return;
    drag.current = null;
    onShift(null);
  }

  function chooseFace(face, disclosure) {
    const [left, top, right, bottom] = face.box;
    onPoint([(left + right) / 2, (top + bottom) / 2]);
    if (disclosure) {
      disclosure.open = false;
      disclosure.querySelector('summary')?.focus();
    }
  }

  function setDecision(value) {
    if (value !== decision) onDecision(unit.id, value);
  }

  function saveDetails(event) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const nextNote = data.get('note');
    const changes = {};
    if (nextNote !== note) changes.notes = { ...decisions.notes, [unit.id]: nextNote };
    if (Object.keys(changes).length) onChange(changes);
  }

  return (
    <article className="cull-panel" style={single ? { '--photo-aspect': aspect } : undefined}>
      <div className="photo__media cull-panel-media">
        <button type="button" className={`cull-preview-button${shift ? ' is-panning' : ''}${browsePhoto ? ' is-fit-photo' : ''}`}
          onPointerDown={startPan} onPointerMove={movePan} onPointerUp={endPan}
          onPointerCancel={cancelPan} onLostPointerCapture={cancelPan}
          onKeyDown={(event) => {
            const direction = ARROWS[event.key];
            if (!direction || browsePhoto) return;
            event.preventDefault();
            onPoint(panPoint(showingCrop ? point : [.5, .5], direction.map((value) => value * (event.shiftKey ? .35 : .12))));
          }}
          onClick={(event) => { if (browsePhoto || !event.detail) onExpand(file, event.currentTarget); }}
          title={browsePhoto ? 'Open fullscreen' : 'Drag to pan. Use arrow keys to pan with the keyboard.'}
          aria-label={`${browsePhoto ? 'Open fullscreen' : 'Pan or enlarge'} ${file.name}`}>
          <img crossOrigin="anonymous" src={missing === source ? preview : source} alt={file.name} draggable={false} loading="lazy" decoding="async"
            style={shift ? { transform: `translate(${shift[0]}%, ${shift[1]}%)` } : undefined}
            onError={() => setMissing(source)} />
        </button>
        <CullIconButton icon="expand" className="cull-image-expand" label={`Enlarge ${file.name}`} onClick={(event) => onExpand(file, event.currentTarget)} />
      </div>
      <div className="cull-panel-details">
        <h3 title={file.name}>{file.name}</h3>
        <small>{[file.size.join(' × '), fileSize(file.bytes), missing === source && native ? 'Native crop unavailable' : file.previewKind].filter(Boolean).join(' · ')}</small>
        {keeperReason && <details className="cull-keeper" key={unit.id}>
          <summary><CullIcon name="info" />Suggested keeper</summary>
          <p>{keeperReason}</p>
        </details>}
        {insight && file.id === unit.primary && <div className="smart-insights">
          {insight.good.slice(0, 2).map(text => <span key={text}>✓ {text}</span>)}
          {insight.caution.slice(0, 2).map(text => <span className="smart-caution" key={text}>{text}</span>)}
        </div>}
        <div className="cull-card-actions" role="group" aria-label={`Actions for ${file.name}`}>
          {!browseOnly && Object.entries(CHOICES).map(([value, label]) => (
            <CullIconButton key={value} icon={value} className={`cull-choice--${value}`}
              label={`${label} ${file.name}`} title={label} aria-pressed={decision === value}
              onClick={() => setDecision(value)} />
          ))}
          {file.faces?.length === 1 && <CullIconButton icon="face"
            label={`Face crop for ${file.name}`} title="Face crop" onClick={() => chooseFace(file.faces[0])} />}
          {(file.faces?.length > 1) && <details className="cull-card-disclosure">
            <summary className="cull-icon-button" aria-label={`Face crops for ${file.name}`} title="Face crops"><CullIcon name="face" /></summary>
            <div className="cull-card-options">
              {file.faces.map((face, index) => <button key={index} type="button" className="btn btn--outline btn--sm"
                onClick={(event) => chooseFace(face, event.currentTarget.closest('details'))}>
                Face {index + 1} · {typeof face.eyes_open !== 'number' ? 'eyes unjudgeable' : face.eyes_open < 4 ? 'eyes may be closed' : 'eyes visible'}
              </button>)}
            </div>
          </details>}
          <details className="cull-card-disclosure">
            <summary className="cull-icon-button" aria-label={`More actions for ${file.name}`} title="Photo details and actions"><CullIcon name="more" /></summary>
            <div className="cull-card-options">
              {file.capture && <small>{file.capture}</small>}
              <small>Estimated detail {file.focus} · Clipped tones {(100 * file.clipping).toFixed(1)}%</small>
              {unit.pairReview && <small>{unit.pairReview}</small>}
              {unit.files.length > 1 && <label>File <select value={member} onChange={(event) => setMember(event.target.value)}>
                {unit.files.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
              </select></label>}
              {!browseOnly && <form className="cull-card-form" key={`${file.id}:${note}`} onSubmit={saveDetails}>
                <label>Decision note <input name="note" defaultValue={note} maxLength={1000} /></label>
                <button type="submit" className="btn btn--outline btn--sm">Save details</button>
              </form>}
              {!browseOnly && decision !== 'undecided' && <button type="button" className="btn btn--outline btn--sm"
                onClick={() => setDecision('undecided')}>Clear decision</button>}
              {canRemove && <button type="button" className="btn btn--outline btn--sm" onClick={onRemove}>Remove from group</button>}
            </div>
          </details>
        </div>
      </div>
    </article>
  );
}

function EnlargedPhoto({ batch, photos, index, onNavigate, onClose }) {
  const dialog = useRef(null);
  const [unavailable, setUnavailable] = useState('');
  const photo = photos[index];
  const canNavigate = photos.length > 1;
  const preview = cullEndpoint(batch, `/preview/${photo.id}`);
  const source = photo.previewKind === 'Decoded image' && unavailable !== photo.id
    ? cullEndpoint(batch, `/detail/${photo.id}`) : preview;

  useEffect(() => {
    const node = dialog.current;
    node.showModal();
    return () => node.close();
  }, []);

  return (
    <dialog ref={dialog} className="cull-lightbox" aria-label="Fullscreen photo viewer"
      onCancel={(event) => { event.preventDefault(); onClose(); }}
      onKeyDown={(event) => {
        if (!canNavigate || !['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
        event.preventDefault();
        onNavigate(event.key === 'ArrowLeft' ? -1 : 1);
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget || event.target.classList.contains('cull-lightbox-stage')) onClose();
      }}>
      <div className="cull-lightbox-stage">
        <img crossOrigin="anonymous" src={source} alt={photo.name} onError={() => { if (source !== preview) setUnavailable(photo.id); }} />
      </div>
      <CullIconButton icon="close" className="cull-lightbox-close" label="Close fullscreen photo" onClick={onClose} autoFocus />
      {canNavigate && <>
        <CullIconButton icon="previous" className="cull-lightbox-previous" label="Previous photo" onClick={() => onNavigate(-1)} />
        <CullIconButton icon="next" className="cull-lightbox-next" label="Next photo" onClick={() => onNavigate(1)} />
      </>}
      <div className="cull-lightbox-caption" aria-live="polite">
        <span>{photo.name}</span><span>{index + 1} / {photos.length}</span>
      </div>
    </dialog>
  );
}

export default function CullWorkspace({ extensionId, duplicates }) {
  const [batch, setBatch] = useState(newBatchFromLocation);
  const [batches, setBatches] = useState([]);
  const [result, setResult] = useState(null);
  const [filter, setFilter] = useState('review');
  const [reviewFilter, setReviewFilter] = useState('all');
  const [groupId, setGroupId] = useState('');
  const [selected, setSelected] = useState(null);
  const [points, setPoints] = useState({});
  const [pan, setPan] = useState(null);
  const [view, setView] = useState('fit');
  const [linked, setLinked] = useState(true);
  const [undo, setUndo] = useState([]);
  const [dialog, setDialog] = useState('');
  const [enlarged, setEnlarged] = useState(null);
  const [detailPanes, setDetailPanes] = useState(null);
  const detailLaunch = useRef(null);
  const enlargeLaunch = useRef(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [pickerProgress, setPickerProgress] = useState(null);
  const [importWarning, setImportWarning] = useState('');
  const [busy, setBusy] = useState(false);
  const [scanMessage, setScanMessage] = useState('');
  const libraryScan = useRef(null);
  useEffect(() => () => { if (standalone) releaseImages(); }, [batch]);
  useEffect(() => () => libraryScan.current?.abort(), []);
  const saving = useRef(false);
  const [resumeCount, setResumeCount] = useState(0);

  useEffect(() => {
    let active = true;
    if (!batch) json('/api/cull/batches').then((data) => { if (active) setBatches(data); })
      .catch((failure) => { if (active) setError(failure.message); });
    return () => { active = false; };
  }, [batch]);

  useEffect(() => {
    if (!batch) return;
    let active = true;
    let timer;
    async function poll() {
      try {
        const status = await json(cullEndpoint(batch));
        if (!active) return;
        setResult(status);
        if (['running', 'importing', 'receiving'].includes(status.status)) timer = setTimeout(poll, 700);
      } catch (failure) {
        if (active) setError(failure.message);
      }
    }
    poll();
    return () => { active = false; clearTimeout(timer); };
  }, [batch, resumeCount]);

  function open(id) {
    const url = new URL(window.location.href);
    if (id) url.searchParams.set('batch', id);
    else url.searchParams.delete('batch');
    window.history.replaceState(null, '', url);
    smart.clear();
    setResult(null);
    setDetailPanes(null);
    setEnlarged(null);
    setFilter('review');
    setReviewFilter('all');
    selectGroup('');
    setUndo([]);
    setError('');
    setNotice('');
    setPickerProgress(null);
    setImportWarning('');
    setBatch(id);
  }

  async function action(task) {
    setError('');
    try { await task(); }
    catch (failure) { setError(failure.message); }
  }

  async function create(source) {
    if (busy) return;
    setBusy(true);
    setError('');
    const controller = new AbortController();
    try {
      if (standalone) {
        libraryScan.current = controller;
        const selection = source.type === 'google'
          ? await recentPhotos(source.limit, controller.signal, setScanMessage) : {};
        const id = await scanInBrowser({ ...source, ...selection }, controller.signal, setScanMessage);
        if (!controller.signal.aborted) open(id);
      } else if (source.type === 'google') {
        libraryScan.current = controller;
        const warning = await startLibraryImport(source, extensionId, {
          signal: controller.signal,
          onBatch: open,
          onProgress: setPickerProgress,
        });
        setImportWarning(warning);
        setResumeCount((count) => count + 1);
      } else {
        const created = await json('/api/cull/batches', source);
        open(created.id);
      }
    } catch (failure) {
      if (!controller.signal.aborted) setError(failure.message);
      setResumeCount((count) => count + 1);
    } finally {
      setScanMessage('');
      libraryScan.current = null;
      setBusy(false);
    }
  }

  async function changeProgress(command) {
    await action(async () => {
      await json(cullEndpoint(batch, `/${command}`), {});
      if (command === 'resume') setResult({ status: 'running' });
      const status = await json(cullEndpoint(batch));
      setResult(status);
      if (status.status === 'running' && command === 'resume') {
        // Reattach the polling lifecycle even though the batch id is unchanged.
        setResumeCount((count) => count + 1);
      }
    });
  }
  async function importPicker() {
    await action(async () => {
      const status = await json(cullEndpoint(batch, '/picker-import'), {});
      setResult(status);
      setResumeCount((count) => count + 1);
    });
  }
  const manifest = result?.manifest;
  const decisions = result?.decisions;
  const groups = manifest?.groups || [];
  const groupedIds = new Set(groups.filter((group) => group.members.length > 1).flatMap((group) => group.members));
  const discardCount = [...groupedIds].filter((id) => decisions.choices[id] === 'discard').length;
  const units = new Map((manifest?.units || []).map((unit) => [unit.id, unit]));
  const types = [...new Set(groups.map((group) => group.type))];
  const ungroupedCount = groups.filter((group) => group.type === 'Ungrouped').length;
  const hasRankedSet = types.includes('User-supplied sets');
  const activeFilters = Number(filter !== 'review') + Number(reviewFilter !== 'all');
  const groupsOfType = groups.filter((group) => {
    if (filter === 'all-groups') return true;
    if (filter === 'review') {
      return group.type === 'User-supplied sets' || (group.members.length > 1 && group.type !== 'Quality flags');
    }
    return group.type === filter;
  });
  const progress = new Map(groupsOfType.map((group) => [group.id, {
    reviewed: group.members.filter((id) => REVIEW_STATUS[decisions.choices[id]]).length,
    flagged: group.members.some((id) => decisions.choices[id] === 'flag'),
  }]));
  const shown = groupsOfType.filter((group) => {
    if (group.type === 'Ungrouped') return reviewFilter === 'all' || filter === 'Ungrouped';
    const { reviewed, flagged } = progress.get(group.id);
    const total = group.members.length;
    return {
      pending: reviewed < total,
      new: reviewed === 0,
      partial: reviewed > 0 && reviewed < total,
      complete: reviewed === total,
      flagged,
    }[reviewFilter] ?? true;
  });
  const group = shown.find((item) => item.id === groupId) || shown[0];
  const smart = useSmartPicks(batch, group, (group?.members || []).map(id => ({
    id, file: primary(units.get(id)), decision: decisions.choices[id],
  })), () => { setSelected(null); resetZoom(); });
  const groupPhotos = smart.rows;
  const ranked = groupPhotos.map(row => row.id);
  const byPhoto = new Map(groupPhotos.map(row => [row.id, row]));
  const personalized = smart.mode !== 'balanced';
  const compared = (selected || []).filter(id => byPhoto.has(id));
  const picked = compared.length ? compared : ranked.slice(0, 2);
  const pickedIds = new Set(picked);
  const showingAll = picked.length === group?.members.length;
  const canExportPacket = picked.length <= MAX_PACKET_FRAMES;
  const fullscreenPhotos = enlarged && groupPhotos.map(({ id, file }) => id === enlarged.unit ? enlarged.file : file);
  const fullscreenIndex = enlarged && groupPhotos.findIndex(({ id }) => id === enlarged.unit);
  const current = group ? group.members.filter((id) => decisions.choices[id] === 'keep') : [];
  const available = ranked.filter(id => (!personalized || byPhoto.get(id).eligible)
    && (!decisions.choices[id] || decisions.choices[id] === 'undecided'));
  const count = decisions?.counts[group?.id] || decisions?.defaultCount || 1;
  const remainingSlots = Math.max(0, count - current.length);
  const suggested = new Set(group && group.members.length > 1 && group.type !== 'Needs review' && !NO_AUTO_SUGGESTION.has(group.type)
    ? available.slice(0, remainingSlots) : []);
  const nextAvailable = units.get(available[remainingSlots]);
  const alternative = nextAvailable && primary(nextAvailable);

  function keeperReason(id) {
    if (!suggested.has(id)) return '';
    if (personalized) return pickReason(byPhoto.get(id), byPhoto.get(available[remainingSlots]), smart.mode);
    const evidence = group.keeperEvidence;
    if (evidence?.winner === id && Array.isArray(evidence.signals)) {
      const reference = units.get(evidence.relativeTo);
      const reasons = evidence.signals.map((signal) => PORTRAIT_REASONS[signal]).filter(Boolean);
      const detail = reasonList.format(reasons);
      if (reference && detail) return `Selected for ${detail} compared with ${primary(reference).name}.`;
    }
    if (evidence?.ranking === 'quality-v2' && evidence.winner === id && alternative && evidence.relativeTo === nextAvailable?.id && Array.isArray(evidence.reasons)) {
      return formatQualityEvidence(evidence.margin, evidence.reasons, alternative.name);
    }
    return explainKeeper(group, primary(units.get(id)), alternative);
  }

  function selectGroup(id) {
    setGroupId(id);
    setSelected(null);
    resetZoom();
  }

  function resetZoom() {
    setPoints({});
    setPan(null);
    setView('fit');
  }

  async function save(changes, restoring = false) {
    if (saving.current) return;
    saving.current = true;
    setBusy(true);
    await action(async () => {
      const value = await json(cullEndpoint(batch, '/decisions'), { ...decisions, ...changes, version: decisions.version });
      setResult((previous) => ({ ...previous, decisions: value }));
      if (changes.splits) {
        setResult(await json(cullEndpoint(batch)));
        selectGroup(group.id);
      }
      setUndo((history) => restoring ? history.slice(0, -1) : [...history, decisions]);
      setNotice('Decisions saved.');
    });
    saving.current = false;
    setBusy(false);
  }

  function showGrouping(result) {
    setResult(result);
    setDialog('');
    selectGroup('');
    setUndo([]);
    setNotice('Grouping updated. Review decisions retained.');
  }

  function removeMember(id) {
    return action(async () => {
      showGrouping(await json(cullEndpoint(batch, '/group-photos'), {
        version: decisions.version, action: 'remove', photos: [id, ...group.members.filter((member) => member !== id)],
      }));
    });
  }

  function decide(id, value) {
    const choices = { ...decisions.choices, [id]: value };
    if (value === 'keep') {
      for (const member of group.members) {
        if (choices[member] !== 'keep') choices[member] = 'discard';
      }
    }
    save({ choices });
  }

  function selectUnit(id) {
    if (pickedIds.has(id)) {
      if (picked.length > 1) setSelected(picked.filter((key) => key !== id));
    } else {
      setSelected([...picked, id]);
    }
  }

  function openComparison() {
    const panes = picked.slice(0, MAX_DETAIL_PANES);
    if (panes.length === 1) {
      panes.push(group.members.find((id) => id !== panes[0]));
    }
    setDetailPanes(panes);
  }

  function replacePane(previous, next) {
    if (previous === next) return;
    setDetailPanes((panes) => panes.map((id) => id === previous ? next : id === next ? previous : id));
  }

  function openFullscreen(unit, file, trigger) {
    enlargeLaunch.current = trigger;
    setEnlarged({ unit, file });
  }

  function navigateFullscreen(step) {
    setEnlarged((current) => {
      const index = groupPhotos.findIndex(({ id }) => id === current.unit);
      const photo = groupPhotos[(index + step + groupPhotos.length) % groupPhotos.length];
      return { unit: photo.id, file: photo.file };
    });
  }

  function closeFullscreen() {
    setEnlarged(null);
    requestAnimationFrame(() => enlargeLaunch.current?.focus({ preventScroll: true }));
  }

  function setPoint(id, point) {
    if (standalone) {
      if (group.members.length > 1) openComparison();
      else openFullscreen(id, primary(units.get(id)), document.activeElement);
      return;
    }
    setView('native');
    setPoints((previous) => ({
      ...previous, ...Object.fromEntries((linked ? picked : [id]).map((key) => [key, point])),
    }));
  }

  return (
    <main id="main" className={`main cull-main${manifest ? ' cull-main--review' : !batch ? ' cull-main--setup' : ''}`}>
      {batch && <header className="cull-page-head">
        <div><h1 className="section__title">{duplicates ? 'Duplicate Finder' : 'Cull photos'}</h1>
          {manifest && <p className="section__sub">{manifest.fileCount} {manifest.fileCount === 1 ? 'file' : 'files'}
            {manifest.units.length !== manifest.fileCount && ` · ${manifest.units.length} review items`}</p>}
        </div>
        {batch && <div className="cull-toolbar" aria-label="Batch actions">
          {manifest && <CullIconButton icon="download" label="Export decisions" onClick={() => action(() =>
            download(cullEndpoint(batch, '/export'), `photo-review-${batch.slice(0, 8)}.json`))} />}
          {manifest?.source === 'library' && <CullIconButton icon="trash" label="Review Google Photos Trash" disabled={busy || !discardCount}
            onClick={() => setDialog('cloud')}>{discardCount > 0 && <span>{discardCount}</span>}</CullIconButton>}
          {result?.localTrashEnabled && manifest?.source === 'local' && <>
            <CullIconButton icon="trash" label="Review macOS Trash" disabled={busy} onClick={() => setDialog('local')} />
            <CullIconButton icon="restore" label="Restore from Trash" disabled={busy} onClick={() => setDialog('restore')} />
          </>}
          {standalone && manifest && <button className="btn btn--outline btn--sm" disabled={busy} onClick={() => {
            if (window.confirm('Remove this review and its stored copies from Chrome? Original photos will stay untouched.')) {
              action(async () => { await forgetReview(batch); open(''); });
            }
          }}>Forget batch</button>}
          <CullIconButton icon="add" className="cull-new-batch" label="New batch" onClick={() => open('')} disabled={busy} />
        </div>}
      </header>}
      {error && <p role="alert" className="error-banner">{error}</p>}
      {importWarning && <p className="cull-import-note" role="status">{importWarning}</p>}
      <span className="sr-only" role="status">{notice}</span>
      {scanMessage && <div className="cull-import-note" role="status">{scanMessage} <button type="button" className="btn btn--outline btn--sm" onClick={() => libraryScan.current?.abort()}>Cancel</button></div>}
      {!batch && <div hidden={!!scanMessage}><BatchSetup extensionId={extensionId} duplicates={duplicates} batches={batches} busy={busy} onCreate={create} onOpen={open} onError={setError} /></div>}
      {batch && !manifest && !error && (!result ? <p className="cull-scan-loading" role="status">Opening batch…</p>
        : result.status === 'receiving' ? <ScanProgress
          result={pickerProgress ? { ...result, stage: pickerProgress.stage || result.stage, total: pickerProgress.total,
            done: pickerProgress.stage === 'listing' ? (pickerProgress.found || 0) : Math.max(result.done || 0, pickerProgress.imported),
            skipped: pickerProgress.skipped } : result}
          onCancel={busy ? () => libraryScan.current?.abort() : undefined}
          onFinishImport={!busy && result.done > 0 ? () => action(() => json(cullEndpoint(batch, '/library-finish'), {})) : undefined}
        />
        : ['running', 'importing'].includes(result.status) ? <ScanProgress result={result}
          onCancel={result.status === 'running' ? () => changeProgress('cancel') : undefined} />
        : <div className="status-card">
        {result?.status === 'picking' ? <>
          <h2 className="status-card__title">Select photos in Google Photos</h2>
          <p className="status-card__sub" role="status">{result.message || 'Choose your photos and click Done in Google Photos. Import starts automatically.'}</p>
          <a className="btn btn--primary cull-picker-open" href={result.pickerUrl} target="_blank"
            rel="noopener noreferrer" onClick={importPicker}>Open Google Photos <span aria-hidden="true">↗</span></a>
        </> : <>
          <h2 className="status-card__title">{result.error || `Batch ${result.status}`}</h2>
          {result.issues?.length > 0 && <ul>{result.issues.map((issue, index) => <li key={index}>{issue.name} · {issue.reason}</li>)}</ul>}
          <button type="button" className="btn btn--primary" onClick={() => changeProgress('resume')}>Resume</button>
        </>}
      </div>)}
      {manifest && <div className="cull-review-layout">
        <aside className="cull-queue" aria-label="Review queue">
          <div className="cull-queue-header">
            <div className="cull-queue-heading">
              <h2>Review queue</h2>
              <span aria-live="polite">{shown.length} {shown.length === 1 ? 'entry' : 'entries'}</span>
            </div>
            <ReviewSettings className="cull-queue-options">
              <summary>
                Options{activeFilters > 0 && <span className="cull-filter-count">{activeFilters}<span className="sr-only"> active {activeFilters === 1 ? 'filter' : 'filters'}</span></span>}
                <CullIcon name="chevron" />
              </summary>
              <div className="cull-queue-options-panel">
                <label>Show
                  <select value={filter} onChange={(event) => { setFilter(event.target.value); if (event.target.value === 'Ungrouped') setReviewFilter('all'); selectGroup(''); }}>
                    <option value="review">{hasRankedSet ? 'Quality ranking' : 'Matches and possible matches'}</option>
                    <option value="all-groups">All photos and groups</option>
                    {types.filter((type) => type !== 'Ungrouped').map((type) => <option key={type} value={type}>{type}</option>)}
                    {ungroupedCount > 0 && <option value="Ungrouped">Ungrouped photos ({ungroupedCount})</option>}
                  </select>
                </label>
                <label>Review status
                  <select value={reviewFilter} disabled={filter === 'Ungrouped'} onChange={(event) => { setReviewFilter(event.target.value); selectGroup(''); }}>
                    {REVIEW_FILTERS.map(([value, label]) => <option value={value} key={value}>{label}</option>)}
                  </select>
                </label>
                {!standalone && !hasRankedSet && <div className="cull-grouping-tools">
                  <button type="button" className="btn btn--ghost btn--sm" disabled={busy} onClick={() => setDialog('similarity')}>Similarity settings</button>
                  <button type="button" className="btn btn--ghost btn--sm" disabled={busy} onClick={() => setDialog('grouping')}>Correct groups</button>
                </div>}
              </div>
            </ReviewSettings>
          </div>
          <ul className="cull-queue-list">
            {shown.map((item) => {
              const { reviewed } = progress.get(item.id);
              const file = primary(units.get(item.members[0]));
              const total = item.members.length;
              const pending = total - reviewed;
              const ungrouped = item.type === 'Ungrouped';
              const category = item.type === 'Quality flags' ? 'Low resolution' : item.type;
              const status = pending ? (total === 1 ? 'Pending' : `${pending} left`) : 'Reviewed';
              return (
                <li key={item.id}>
                  <button type="button" className="cull-queue-row"
                    aria-label={[file.name, ungrouped ? 'No review needed' : category,
                      total > 1 && !ungrouped && `${total} photos`, !ungrouped && status].filter(Boolean).join(' ')}
                    aria-current={item.id === group?.id ? 'true' : undefined}
                    onClick={() => selectGroup(item.id)}>
                    <img crossOrigin="anonymous" src={cullEndpoint(batch, `/preview/${file.id}`)} alt="" loading="lazy" />
                    <span className="cull-queue-photo">
                      <strong title={file.name}>{file.name}</strong>
                      <small title={ungrouped ? undefined : category}>{ungrouped ? 'No review needed' : category}</small>
                    </span>
                    {!ungrouped && <span className="cull-queue-progress">
                      {total > 1 && <small>{total} photos</small>}
                      {pending ? <small>{status}</small> : <span className="cull-queue-reviewed" title={status}>
                        <CullIcon name="keep" /><span className="sr-only">{status}</span>
                      </span>}
                    </span>}
                  </button>
                </li>
              );
            })}
          </ul>
          {manifest.skipped.length > 0 && <details className="cull-skipped">
            <summary>Skipped files ({manifest.skipped.length})</summary>
            <ul>{manifest.skipped.map((item, index) => <li key={index}>{item.name} · {item.reason}</li>)}</ul>
          </details>}
        </aside>
        <section aria-label="Photo review">
          {manifest.aiReview?.message && <p className="cull-ai-note" role="status">{manifest.aiReview.message}</p>}
          {manifest.aiReview?.status === 'complete' && !manifest.aiReview.message && !manifest.aiReview.groups &&
            <p className="cull-ai-note" role="status">No additional groups found in the AI check.</p>}
          {!group ? <div className="empty cull-empty">
            <h2 className="empty__title">{filter === 'review' && reviewFilter === 'all' ? 'No matching groups' : 'No photos match these filters'}</h2>
            {reviewFilter !== 'all' && <p className="empty__sub">
              {filter !== 'all-groups' && <button type="button" className="btn btn--outline" onClick={() => setFilter('all-groups')}>Show all categories</button>}
              <button type="button" className="btn btn--ghost" onClick={() => setReviewFilter('all')}>Clear status filter</button>
            </p>}
            {filter === 'review' && types.includes('Quality flags') && <p className="empty__sub">
              <button type="button" className="btn btn--outline" onClick={() => setFilter('Quality flags')}>View low-resolution photos</button>
            </p>}
            {ungroupedCount > 0 && <>
              <p className="empty__sub">{ungroupedCount} {ungroupedCount === 1 ? 'photo was' : 'photos were'} left ungrouped.</p>
              <button type="button" className="btn btn--outline" onClick={() => setFilter('Ungrouped')}>View ungrouped photos</button>
            </>}
          </div> : <section className="group cull-group" aria-labelledby="cull-group-title">
            <header className="group__head">
              <div className="cull-group-heading">
                <h2 id="cull-group-title" className="group__label">{group.type === 'Ungrouped' ? 'Ungrouped photo' : group.type}</h2>
                <span className="cull-group-count">{group.members.length} {group.members.length === 1 ? 'photo' : 'photos'}</span>
              </div>
              <div className="cull-group-tools">
                <CullIconButton icon="undo" label="Undo" disabled={busy || !undo.length} onClick={() => save(undo.at(-1), true)} />
                {view === 'native' && <button type="button" className="btn btn--outline btn--sm"
                  title="Fit all group previews and reset pan" onClick={resetZoom}>Reset zoom</button>}
                <ReviewSettings className="cull-group-settings" key={group.id}>
                  <summary className="cull-icon-button" aria-label="Review settings" title="Review settings"><CullIcon name="settings" /></summary>
                  <fieldset className="cull-controls" disabled={busy} aria-label="Review preferences">
                    <p>{group.reason}</p>
                    {group.members.length > 1 && <p>Keeping a photo proposes the other frames for discard. You can keep more than one.</p>}
                    <label>Default keepers <input type="number" min="1" key={decisions.defaultCount} defaultValue={decisions.defaultCount}
                      onBlur={(event) => {
                        const value = Number(event.target.value);
                        if (Number.isInteger(value) && value > 0 && value !== decisions.defaultCount) save({ defaultCount: value });
                      }} /></label>
                    <label>Group keepers <input type="number" min="1" placeholder="Default" key={`${group.id}-${decisions.counts[group.id] || ''}`}
                      defaultValue={decisions.counts[group.id] || ''} onBlur={(event) => {
                        const value = Number(event.target.value);
                        const counts = { ...decisions.counts };
                        if (!event.target.value && counts[group.id]) { delete counts[group.id]; save({ counts }); }
                        else if (Number.isInteger(value) && value > 0 && value !== counts[group.id]) save({ counts: { ...counts, [group.id]: value } });
                      }} /></label>
                    {!standalone && <>
                    <label>View <select value={view} onChange={(event) => event.target.value === 'fit' ? resetZoom() : setView(event.target.value)}><option value="fit">Fit</option><option value="native">Native crop</option></select></label>
                    <label className="cull-check"><input type="checkbox" checked={linked} onChange={(event) => setLinked(event.target.checked)} /> Link crops</label>
                    <button type="button" className="btn btn--outline btn--sm cull-action-with-icon" onClick={() => action(() =>
                      download(cullEndpoint(batch, '/agent-packet'), 'photo-agent-review.zip', { frames: picked }))}
                      title="Download selected previews and measurements as a ZIP" disabled={!canExportPacket}><CullIcon name="download" />Export AI review packet</button>
                    {!canExportPacket && <p>Select up to {MAX_PACKET_FRAMES} photos to export a review packet.</p>}
                    </>}
                  </fieldset>
                </ReviewSettings>
                {group.members.length > 1 && <button type="button" className="cull-detail-launch cull-action-with-icon" ref={detailLaunch}
                  title={`Compare up to ${MAX_DETAIL_PANES} photos with linked zoom and pan`} onClick={openComparison}><CullIcon name="compare" />Compare fine detail</button>}
              </div>
            </header>
            {NO_AUTO_SUGGESTION.has(group.type) && <p className="cull-ai-note">{group.reason} Keep marks other photos in this group for discard unless you already kept them.</p>}
            {group.type === 'Ungrouped' && <p className="cull-ai-note">No matching photo. No review needed.</p>}
            <SmartPicks batch={batch} group={group} picks={smart} openPhoto={openFullscreen} busy={busy} />
            {group.members.length > 2 && <div className="cull-group-photos">
              <div className="cull-filmstrip-heading">
                <div className="cull-filmstrip-tools">
                  <p>{picked.length} of {group.members.length} in view</p>
                  <button type="button" className="btn btn--ghost btn--sm" onClick={() => setSelected(showingAll ? null : ranked)}>
                    {showingAll ? 'Show first two' : 'Select all'}
                  </button>
                </div>
                {groupPhotos.some(({ decision }) => REVIEW_STATUS[decision]) && <span className="cull-reviewed-legend">Reviewed</span>}
              </div>
              <ul className="group__photos cull-filmstrip" aria-label="Photos in this group">
                {groupPhotos.map(({ id, file, decision }) => <PhotoCard key={id} name={file.name} src={cullEndpoint(batch, `/preview/${file.id}`)}
                  selected={pickedIds.has(id)} selectionLabel={`Compare ${file.name}`} onSelect={() => selectUnit(id)}
                  reviewStatus={REVIEW_STATUS[decision]} />)}
              </ul>
            </div>}
            <fieldset className={`cull-compare${group.members.length === 1 ? ' cull-compare--single' : ''}`} aria-label="Review photos" disabled={busy}>
              {picked.map((id) => <ComparePanel key={id} batch={batch} unit={units.get(id)}
                decisions={decisions} decision={decisions.choices[id] || 'undecided'} keeperReason={keeperReason(id)}
                insight={smart.enabled && (smart.mode !== 'me' || smart.result?.matches) ? byPhoto.get(id) : null}
                single={group.members.length === 1} browseOnly={group.type === 'Ungrouped'} native={view === 'native'} point={points[id] || [.5, .5]} onPoint={(point) => setPoint(id, point)}
                shift={pan && (linked || pan.id === id) ? pan.shift : null} onShift={(shift) => setPan(shift ? { id, shift } : null)}
                onDecision={decide} onChange={save} onExpand={(file, trigger) => openFullscreen(id, file, trigger)}
                canRemove={!standalone && group.members.length > 1 && group.members.length <= 32 && !hasRankedSet}
                onRemove={() => removeMember(id)} />)}
            </fieldset>
          </section>}
        </section>
      </div>}
      {['similarity', 'grouping'].includes(dialog) && <SimilarityReview key={dialog} mode={dialog} batch={batch} units={units}
        initial={manifest.similarity || 'similar-shots'} version={decisions.version} photos={picked}
        onApply={showGrouping} onClose={() => setDialog('')} />}
      {dialog && !['similarity', 'grouping'].includes(dialog) && <CullActions key={dialog} mode={dialog} onClose={() => setDialog('')} batch={batch} units={units} version={decisions.version} extensionId={extensionId} />}
      {detailPanes && group && <CompareViewer batch={batch} selected={detailPanes} initialLinked={linked} onReplace={replacePane}
        photos={groupPhotos} onExpand={openFullscreen}
        onClose={() => {
          setDetailPanes(null);
          requestAnimationFrame(() => detailLaunch.current?.focus({ preventScroll: true }));
        }} />}
      {fullscreenIndex >= 0 && enlarged && <EnlargedPhoto batch={batch} photos={fullscreenPhotos} index={fullscreenIndex}
        onNavigate={navigateFullscreen} onClose={closeFullscreen} />}
    </main>
  );
}
