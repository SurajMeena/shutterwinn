import { fireEvent, render, screen, within } from '@testing-library/react';
import App from './App';
import { pickReason, rankPhotos } from './pickRanking';

const face = (smile, eyes_open) => ({ smile, eyes_open, detail: 80, box: [.3, .2, .5, .55] });
const photos = [
  [face(5, 9), face(9, 1)],
  [face(9, 9), face(8, 9)],
  [face(10, 9), face(10, 2)],
].map((faces, i) => {
  const id = String(i);
  return { id, file: { id, faces, name: id + '.jpg', size: [1000, 600], focus: 30 - i, clipping: .01 } };
});

test('priorities distinguish individual expressions, group blinks, matches and technical quality', () => {
  expect(rankPhotos(photos, 'smile')[0].id).toBe('2');
  expect(rankPhotos(photos, 'group')[0].id).toBe('1');
  expect(rankPhotos(photos, 'technical')[0].id).toBe('0');
  expect(rankPhotos(photos, 'custom', null, { eyes: 1 })[0].id).toBe('1');
  const ranked = rankPhotos(photos, 'me', { 0: [0], 1: [1], 2: [] });
  expect(ranked.map(row => row.id)).toEqual(['1', '0', '2']);
  expect(pickReason(ranked[0], ranked[1], 'me')).toContain('more visible smile');
  expect(ranked[1].caution).toContain('Someone else may be blinking');
  expect(ranked[2].eligible).toBe(false);
  expect(rankPhotos(photos, 'balanced')).toMatchObject(photos);
  expect(rankPhotos([{ file: { faces: [face(null, null)] } }], 'smile')[0].eligible).toBe(false);
});

test('Best of me requests matching only after confirmation and never writes decisions', async () => {
  const batch = 'a'.repeat(32);
  window.history.replaceState(null, '', '/review/?batch=' + batch);
  const units = photos.map(({ id, file }) => ({ id, primary: id, files: [file] }));
  const groups = [{ id: 'g', type: 'Near duplicates', members: ['0', '1', '2'] }];
  const requests = [];
  vi.stubGlobal('fetch', vi.fn(async (url, options) => {
    if (options) requests.push([url, JSON.parse(options.body)]);
    return { ok: true, json: async () => options ? { 0: [0], 1: [1], 2: [] } : {
      manifest: { units, groups, source: 'local', fileCount: 3, skipped: [] },
      decisions: { version: 0, choices: { 2: 'flag' }, counts: {}, defaultCount: 1 },
    } };
  }));
  try {
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Best of me' }));
    const bar = within(screen.getByRole('group', { name: 'Smart picks' }));
    fireEvent.click(bar.getByRole('button', { name: 'Face 1' }));
    expect(requests).toEqual([]);
    fireEvent.click(bar.getByText('Find best shots'));
    await bar.findByText(/2 of 3 frames matched/);
    expect(bar.getAllByRole('button', { name: /^Open / })[0]).toHaveAccessibleName('Open 1.jpg');
    expect(screen.getByText('Suggested keeper').closest('.cull-panel')).toHaveTextContent('1.jpg');
    fireEvent.click(bar.getByText('Balanced'));
    expect(screen.getByText('Suggested keeper').closest('.cull-panel')).toHaveTextContent('0.jpg');
    expect(requests).toEqual([['/api/cull/' + batch + '/match-faces', { group: 'g', source: '0', indices: [0] }]]);
  } finally {
    vi.unstubAllGlobals();
    window.history.replaceState(null, '', '/');
  }
});
