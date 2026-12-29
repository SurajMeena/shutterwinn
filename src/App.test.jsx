import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import App from './App';

function connectedChrome(permission = () => true) {
  return { runtime: { connect: () => {
    let receive;
    return {
      onMessage: { addListener: listener => { receive = listener; } },
      onDisconnect: { addListener: vi.fn() },
      disconnect: vi.fn(),
      postMessage: ({ action }) => {
        if (['checkExtension', 'requestImportAccess'].includes(action)) receive({type: 'available', granted: permission(action)});
      },
    };
  } } };
}

beforeEach(() => vi.stubGlobal('chrome', connectedChrome()));
afterEach(() => vi.unstubAllGlobals());

test('guide missing-extension users without creating an import, then reconnect on focus', async () => {
  vi.stubGlobal('chrome', undefined);
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => [] })));
  window.history.replaceState(null, '', '/review/');
  render(<App />);
  expect(screen.getByLabelText('Folder path')).toBeVisible();
  fireEvent.click(await screen.findByRole('button', {name: /Set up Google Photos/}));
  expect(screen.getByText('Connect Google Photos')).toBeVisible();
  expect(screen.queryByText('Select photos in Google Photos')).toBeNull();
  fireEvent.click(screen.getByText('Can’t find the folder?'));
  expect(screen.getByText('Download the extension ZIP').getAttribute('href')).toMatch(/shutterwinn-extension.zip$/);
  fireEvent.click(screen.getByText('Check connection'));
  expect(await screen.findByText(/Extension not detected/)).toBeVisible();
  expect(fetch.mock.calls.some(([url]) => url === '/api/cull/library')).toBe(false);
  vi.stubGlobal('chrome', connectedChrome());
  fireEvent.focus(window);
  expect(await screen.findByText('Select photos in Google Photos')).toBeVisible();
  expect(screen.queryByText('Connect Google Photos')).toBeNull();
});

test('Duplicate Finder uses ShutterWinn review with near-identical matching', async () => {
  const previous = global.fetch;
  global.fetch = vi.fn(async (url) => ({ ok: true, json: async () =>
    url.endsWith('/batches') ? [] : { preset: 'same-scene', aiReview: true } }));
  try {
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'Duplicate Finder' }));
    expect(screen.getByRole('heading', { name: 'Duplicate Finder' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Google Photos' })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(await screen.findByText('Scan options'));
    expect(screen.getByLabelText('Scan mode')).toHaveValue('near-identical');
    fireEvent.click(screen.getByRole('button', { name: 'Select photos in Google Photos' }));
    await waitFor(() => expect(global.fetch).toHaveBeenCalledWith('/api/cull/library',
      expect.objectContaining({
        method: 'POST',
        body: expect.stringContaining('"scope":"select"'),
      })));
    expect(global.fetch).toHaveBeenCalledWith('/api/cull/library',
      expect.objectContaining({
        method: 'POST',
        body: expect.stringContaining('"similarity":"near-identical"'),
      }));
  } finally {
    global.fetch = previous;
  }
});

test('collapsed scan options still apply when starting a local batch', async () => {
  const previousFetch = global.fetch;
  window.history.replaceState(null, '', '/review/');
  const create = vi.fn();
  global.fetch = vi.fn(async (url, options) => {
    if (options?.method === 'POST') {
      create(JSON.parse(options.body));
      return { ok: true, json: async () => ({ id: 'b'.repeat(32) }) };
    }
    return { ok: true, json: async () => url.endsWith('/similarity-settings')
      ? { preset: 'same-scene', aiReview: true }
      : url.endsWith('/batches') ? [] : { status: 'cancelled' } };
  });
  try {
    render(<App />);
    const sample = screen.getByRole('button', { name: 'Keep sample 3' });
    fireEvent.click(sample);
    expect(sample).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(screen.getByRole('button', { name: 'Google Photos' }));
    expect(await screen.findByText('Select photos in Google Photos')).toBeVisible();
    expect(screen.getByText(/Imports connect to Google Photos/)).toBeVisible();
    expect(screen.queryByText(/full library/i)).toBeNull();
    fireEvent.click(screen.getByText('By year'));
    expect(screen.getByLabelText('Year')).toBeVisible();
    fireEvent.click(screen.getByText('Date range'));
    expect(screen.getByLabelText('From')).toBeVisible();
    expect(screen.getByLabelText('To')).toBeVisible();
    fireEvent.click(screen.getByText('Choose manually'));
    expect(screen.getByText('Select photos in Google Photos')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Local folder' }));
    const scanOptions = await screen.findByText('Scan options');
    await screen.findByText('Same scene · Local AI');
    expect(screen.getByLabelText('Specific files')).not.toBeVisible();
    fireEvent.change(screen.getByLabelText('Folder path'), { target: { value: '/Photos' } });
    fireEvent.click(scanOptions);
    expect(screen.getByLabelText('Specific files')).not.toBeVisible();
    fireEvent.change(screen.getByLabelText('Scan mode'), { target: { value: 'quality' } });
    expect(screen.queryByLabelText('Uncertain matches')).toBeNull();
    fireEvent.change(screen.getByLabelText('Scan mode'), { target: { value: 'same-scene' } });
    fireEvent.click(screen.getByText('Advanced'));
    expect(screen.getByLabelText('Specific files')).toBeVisible();
    fireEvent.change(screen.getByLabelText('Specific files'), { target: { value: 'trip/a.jpg' } });
    fireEvent.change(screen.getByLabelText('Local model folder'), { target: { value: '/Models/DINO' } });
    fireEvent.click(scanOptions);
    expect(screen.getByLabelText('Specific files')).not.toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Analyze photos' }));
    await screen.findByText('Batch cancelled');
    expect(create).toHaveBeenCalledWith({
      type: 'local', folder: '/Photos', files: ['/Photos/trip/a.jpg'], recursive: true,
      rankOnly: false, similarity: 'same-scene', aiReview: true, aiModel: '/Models/DINO',
    });
  } finally {
    global.fetch = previousFetch;
    window.history.replaceState(null, '', '/');
  }
});

test('culling shows matches by default and labels individual photos when requested', async () => {
  const previousFetch = global.fetch;
  const batch = 'a'.repeat(32);
  window.history.replaceState(null, '', `/review/?batch=${batch}`);
  const units = ['one', 'two', 'three', 'solo', 'low'].map((id) => ({
    id, primary: id, files: [{ id, name: `${id}.jpg`, size: [1200, 800], bytes: 1600000, previewKind: 'Decoded image', clipping: 0 }],
  }));
  const manifest = {
    units, source: 'local', fileCount: 5, skipped: [],
    groups: [
      { id: 'exact', type: 'Exact byte matches', members: ['one', 'two', 'three'], reason: 'Same bytes.' },
      { id: 'quality', type: 'Quality flags', members: ['low'], reason: 'The native image contains fewer than 2 megapixels.' },
      { id: 'single', type: 'Ungrouped', members: ['solo'], reason: 'No verified equivalent.' },
    ],
  };
  let decisions = { version: 0, choices: {}, counts: {}, defaultCount: 1 };
  global.fetch = vi.fn(async (url, options) => {
    if (url.endsWith('/decisions')) {
      const body = JSON.parse(options.body);
      expect(body.version).toBe(decisions.version);
      decisions = { ...body, version: body.version + 1 };
      return { ok: true, json: async () => decisions };
    }
    return { ok: true, json: async () => ({ manifest, decisions }) };
  });
  try {
    render(<App />);
    const queue = await screen.findByRole('complementary', { name: /review queue/i });
    expect(screen.getByRole('button', { name: 'Compare fine detail' })).toBeInTheDocument();
    expect(within(queue).getByRole('button', { name: /one.jpg exact byte matches 3 photos 3 left/i })).toHaveAttribute('aria-current', 'true');
    expect(within(queue).queryByRole('button', { name: /solo.jpg/i })).not.toBeInTheDocument();
    expect(within(queue).queryByRole('button', { name: /low.jpg/i })).not.toBeInTheDocument();
    const settings = screen.getByLabelText('Review settings');
    const panel = settings.closest('details');
    fireEvent.click(settings);
    fireEvent.click(screen.getByLabelText('Link crops'));
    expect(panel.open).toBe(true);
    fireEvent.click(screen.getByText('Review queue'));
    expect(panel.open).toBe(false);
    fireEvent.click(settings);
    fireEvent.keyDown(settings, {key: 'Escape'});
    expect(panel.open).toBe(false);
    expect(settings).toHaveFocus();
    fireEvent.keyDown(screen.getByRole('button', {name: 'Pan or enlarge one.jpg'}), {key: 'ArrowRight'});
    expect(screen.getByRole('img', {name: 'one.jpg'}).src).toContain('/crop/one');
    fireEvent.click(screen.getByRole('button', {name: 'Reset zoom'}));
    for (const id of ['one', 'two']) {
      expect(screen.getByRole('img', {name: id + '.jpg'}).src).toContain('/preview/' + id);
    }
    expect(screen.queryByText('Reset zoom')).toBeNull();
    expect(within(queue).getByText('Options').closest('details')).not.toHaveAttribute('open');
    fireEvent.click(within(queue).getByText('Options'));
    expect(within(queue).getByRole('button', { name: 'Similarity settings' })).toBeVisible();
    fireEvent.change(within(queue).getByRole('combobox', { name: 'Show' }), { target: { value: 'Quality flags' } });
    expect(within(queue).getByRole('button', { name: /low.jpg low resolution/i })).toBeInTheDocument();
    expect(within(queue).getByText(/active filter$/i)).toBeInTheDocument();
    fireEvent.change(within(queue).getByRole('combobox', { name: 'Show' }), { target: { value: 'review' } });
    const filmstrip = screen.getByRole('list', { name: 'Photos in this group' });
    expect(within(filmstrip).getAllByRole('checkbox')).toHaveLength(3);
    expect(within(filmstrip).getByRole('checkbox', { name: 'Compare three.jpg' })).not.toBeChecked();
    expect(within(filmstrip).getByRole('checkbox', { name: 'Compare three.jpg' })).not.toHaveAccessibleDescription();
    const reason = screen.getByText(/files in this group have identical bytes/i);
    expect(reason).not.toBeVisible();
    fireEvent.click(screen.getByText('Suggested keeper'));
    expect(reason).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Keep one.jpg' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Propose discard two.jpg' })).toHaveAttribute('aria-pressed', 'true'));
    expect(decisions.choices).toEqual({ one: 'keep', two: 'discard', three: 'discard' });
    expect(within(queue).getByRole('button', { name: /one.jpg exact byte matches 3 photos reviewed/i })).toBeInTheDocument();
    expect(within(filmstrip).getByRole('checkbox', { name: 'Compare one.jpg' })).toHaveAccessibleDescription('Reviewed · Marked Keep');
    const third = within(filmstrip).getByRole('checkbox', { name: 'Compare three.jpg' });
    expect(third).toHaveAccessibleDescription('Reviewed · Proposed for discard');
    expect(third).not.toBeChecked();
    fireEvent.click(screen.getByRole('button', { name: 'Keep two.jpg' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Keep two.jpg' })).toHaveAttribute('aria-pressed', 'true'));
    expect(decisions.choices).toEqual({ one: 'keep', two: 'keep', three: 'discard' });
    expect(within(filmstrip).getByRole('checkbox', { name: 'Compare two.jpg' })).toHaveAccessibleDescription('Reviewed · Marked Keep');
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Keep two.jpg' })).toHaveAttribute('aria-pressed', 'false'));
    expect(decisions.choices).toEqual({ one: 'keep', two: 'discard', three: 'discard' });
    fireEvent.click(screen.getByLabelText('Review settings'));
    fireEvent.change(screen.getByRole('combobox', { name: 'View' }), { target: { value: 'native' } });
    expect(screen.getByRole('img', { name: 'one.jpg' })).toHaveAttribute('src', expect.stringContaining('/crop/one?'));
    fireEvent.change(within(queue).getByRole('combobox', { name: 'Show' }), { target: { value: 'Ungrouped' } });
    expect(screen.getByRole('img', { name: 'solo.jpg' })).toHaveAttribute('src', `/api/cull/${batch}/preview/solo`);
    expect(screen.getByRole('button', { name: 'Open fullscreen solo.jpg' })).toBeInTheDocument();
    expect(within(queue).getByRole('button', { name: /solo.jpg no review needed/i })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Keep solo.jpg' })).not.toBeInTheDocument();
    expect(screen.getByText(/1200 × 800 · 1.6 MB/)).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Propose discard solo.jpg' })).not.toBeInTheDocument();
    expect(screen.queryByText('Decision note')).not.toBeInTheDocument();
    fireEvent.click(screen.getByLabelText('More actions for solo.jpg'));
    expect(screen.queryByLabelText('Decision note')).not.toBeInTheDocument();
  } finally {
    global.fetch = previousFetch;
    window.history.replaceState(null, '', '/');
  }
});

test.each(['AI suggestions', 'Same scene suggestions', 'Grouped by you'])(
  'Keep proposes every other photo in %s and leaves unrelated photos alone',
  async (type) => {
    const previous = global.fetch;
    const batch = 'b'.repeat(32);
    window.history.replaceState(null, '', `/review/?batch=${batch}`);
    const members = ['one', 'two', 'three'];
    const units = [...members, 'other'].map(id => ({
      id, primary: id, files: [{ id, name: `${id}.jpg`, size: [1200, 800], bytes: 100, clipping: 0 }],
    }));
    const manifest = {
      units, source: 'local', fileCount: 4, skipped: [],
      groups: [{ id: 'group', type, members, reason: 'Similar frames' }],
    };
    let decisions = { version: 0, choices: { other: 'flag' }, counts: {}, defaultCount: 1 };
    global.fetch = vi.fn(async (url, options) => {
      if (url.endsWith('/decisions')) {
        decisions = { ...JSON.parse(options.body), version: decisions.version + 1 };
        return { ok: true, json: async () => decisions };
      }
      return { ok: true, json: async () => ({ manifest, decisions }) };
    });
    try {
      render(<App />);
      fireEvent.click(await screen.findByRole('button', { name: 'Keep one.jpg' }));
      await waitFor(() => expect(decisions.choices).toEqual({
        one: 'keep', two: 'discard', three: 'discard', other: 'flag',
      }));
      fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
      await waitFor(() => expect(decisions.choices).toEqual({ other: 'flag' }));
    } finally {
      global.fetch = previous;
      window.history.replaceState(null, '', '/review/');
    }
  },
);

test('quality-v2 keeper explanation shows specific signals and trade-offs', async () => {
  const previousFetch = global.fetch;
  const batch = 'c'.repeat(32);
  window.history.replaceState(null, '', `/review/?batch=${batch}`);
  const units = [
    {
      id: 'winner', primary: 'winner', files: [{
        id: 'winner', name: 'winner.jpg', size: [3000, 2000], bytes: 2400000, previewKind: 'Decoded image', clipping: 0.01, focus: 20,
        quality: { version: 2, sharpness: 140, sharpnessCenter: 180, noise: 0.5, shadowClip: 0.01, highlightClip: 0.005, meanLuma: 120, dynamicRange: 190 },
      }],
    },
    {
      id: 'other', primary: 'other', files: [{
        id: 'other', name: 'other.jpg', size: [4000, 3000], bytes: 3200000, previewKind: 'Decoded image', clipping: 0.08, focus: 14,
        quality: { version: 2, sharpness: 90, sharpnessCenter: 95, noise: 2.6, shadowClip: 0.01, highlightClip: 0.07, meanLuma: 165, dynamicRange: 150 },
      }],
    },
  ];
  const manifest = {
    units, source: 'local', fileCount: 2, skipped: [],
    groups: [{
      id: 'g1', type: 'Similar groups', members: ['winner', 'other'], reason: 'Matched pair.',
      keeperRanking: 'quality-v2',
      keeperEvidence: {
        ranking: 'quality-v2', winner: 'winner', relativeTo: 'other', margin: 'clear',
        reasons: [
          { key: 'sharpness', better: true, summary: '89% sharper center detail' },
          { key: 'clipping', better: true, summary: 'less highlight clipping (0.5% vs 7.0%)' },
          { key: 'resolution', better: false, summary: 'lower resolution (6 vs 12 MP)' },
        ],
      },
    }],
  };
  global.fetch = vi.fn(async () => ({ ok: true, json: async () => ({ manifest, decisions: { version: 0, choices: {}, counts: {}, defaultCount: 1 } }) }));
  try {
    render(<App />);
    fireEvent.click(await screen.findByText('Suggested keeper'));
    expect(screen.getByText(/89% sharper center detail/i)).toBeVisible();
    expect(screen.getByText(/trade-off: lower resolution \(6 vs 12 MP\)/i)).toBeVisible();
  } finally {
    global.fetch = previousFetch;
    window.history.replaceState(null, '', '/');
  }
});

test('ask before selection, handle denial and recheck access before creating a batch', async () => {
  let granted = false;
  const permissions = vi.fn(() => granted);
  vi.stubGlobal('chrome', connectedChrome(permissions));
  vi.stubGlobal('fetch', vi.fn(async () => ({ok: true, json: async () => []})));
  window.history.replaceState(null, '', '/review/');
  render(<App />);
  fireEvent.click(screen.getByRole('button', {name: 'Google Photos'}));
  const enable = await screen.findByText('Enable Google Photos access');
  expect(permissions).not.toHaveBeenCalledWith('requestImportAccess');
  expect(screen.queryByText('Select photos in Google Photos')).toBeNull();
  fireEvent.click(enable);
  expect(await screen.findByText(/Access wasn’t granted/)).toBeVisible();
  expect(permissions).toHaveBeenCalledWith('requestImportAccess');
  granted = true;
  fireEvent.click(enable);
  expect(await screen.findByText('Select photos in Google Photos')).toBeVisible();
  granted = false;
  fireEvent.click(screen.getByText('Select photos in Google Photos'));
  expect(await screen.findByText('Enable Google Photos access')).toBeVisible();
  expect(fetch.mock.calls.some(([url]) => url === '/api/cull/library')).toBe(false);
});

test('cloud matching is opt-in and keys are cleared on provider changes and excluded from batch JSON', async () => {
  window.history.replaceState(null, '', '/review/');
  const fetch = vi.fn(async (url, options) => ({ ok: true, json: async () => options
    ? { id: 'c'.repeat(32) } : url.endsWith('/similarity-settings') ? { preset: 'similar-shots', aiReview: false }
      : url.endsWith('/batches') ? [] : { status: 'cancelled' } }));
  vi.stubGlobal('fetch', fetch);
  try {
    render(<App />);
    fireEvent.click(await screen.findByText('Scan options'));
    fireEvent.change(screen.getByLabelText('Folder path'), { target: { value: '/Photos' } });
    const select = screen.getByLabelText('Uncertain matches');
    expect(select).toHaveValue('off');
    expect(screen.getByText(/No scan data goes to external servers/)).toBeVisible();
    fireEvent.change(select, { target: { value: 'local' } });
    expect(screen.getByText(/Analysis stays on your device/)).toBeVisible();
    fireEvent.change(select, { target: { value: 'claude' } });
    expect(screen.queryByText(/No scan data goes to external servers/)).toBeNull();
    expect(screen.getByText(/sends cropped previews to Claude/)).toBeVisible();
    fireEvent.change(screen.getByLabelText('Claude API key'), { target: { value: 'first-secret' } });
    fireEvent.change(select, { target: { value: 'openai' } });
    const submit = screen.getByRole('button', { name: 'Analyze photos' });
    expect(submit).toBeDisabled();
    fireEvent.click(screen.getByText('Scan options'));
    expect(screen.getByText(/sends cropped previews to OpenAI/)).toBeVisible();
    fireEvent.click(screen.getByText('Scan options'));
    expect(screen.getByText(/12 pairs per check/)).toBeVisible();
    fireEvent.change(screen.getByLabelText('OpenAI API key'), { target: { value: 'test-secret' } });
    fireEvent.click(submit);
    await screen.findByText('Batch cancelled');
    const [, request] = fetch.mock.calls.find(([, options]) => options?.method === 'POST');
    expect(request.headers['ShutterWinn-AI-Key']).toBe('test-secret');
    expect(request.body).not.toContain('secret');
    expect(JSON.parse(request.body)).toMatchObject({ aiProvider: 'openai', aiReview: true });
  } finally {
    window.history.replaceState(null, '', '/');
  }
});
