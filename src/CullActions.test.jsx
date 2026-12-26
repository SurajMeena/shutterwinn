import { fireEvent, render, screen } from '@testing-library/react';
import CullActions from './CullActions';

const items = ['a', 'b', 'c'].map(key => ({key, filename: key + '.jpg'}));
const units = new Map(items.map(({key}) => [key, {primary: key, files: [{id: key}]}]));
const response = value => ({ok: true, json: async () => value});

beforeEach(() => {
  localStorage.clear();
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
});
afterEach(() => vi.unstubAllGlobals());

async function move(states) {
  vi.stubGlobal('fetch', vi.fn(async () => response({items})));
  let receive;
  const port = {
    onMessage: {addListener: fn => { receive = fn; }},
    onDisconnect: {addListener: vi.fn()},
    disconnect: vi.fn(),
    postMessage: () => {
      for (const [index, state] of states.entries()) {
        receive({type: 'progress', key: items[index].key, state: 'opening'});
        receive({type: 'progress', key: items[index].key, state, reason: state === 'skipped' ? 'ID mismatch' : undefined});
      }
      receive({type: 'complete'});
    },
  };
  vi.stubGlobal('chrome', {runtime: {connect: () => port}});
  render(<CullActions mode="cloud" batch="test" units={units} onClose={vi.fn()} />);
  fireEvent.click(await screen.findByText('Move selected to Trash (3)'));
  await screen.findByText('Done');
}

test('all confirmed moves replace the destructive action with Done', async () => {
  await move(['moved', 'moved', 'moved']);
  expect(screen.getByText('3 of 3 in Google Photos Trash')).toBeVisible();
  expect(screen.queryByText(/Move selected/)).toBeNull();
});

test('unconfirmed moves and untouched photos remain distinct', async () => {
  await move(['moved', 'unconfirmed']);
  expect(screen.getByText('1 of 3 in Google Photos Trash')).toBeVisible();
  expect(screen.getByText('1 unconfirmed · 1 not processed')).toBeVisible();
  expect(screen.getByRole('button', {name:'Retry Trash for b.jpg'})).toBeVisible();
  expect(screen.getByText('Move selected to Trash (1)')).toBeVisible();
});

test('skipped photos do not count as moved', async () => {
  await move(['skipped', 'moved', 'moved']);
  expect(screen.getByText('2 of 3 in Google Photos Trash')).toBeVisible();
  expect(screen.getByText('Skipped · ID mismatch')).toBeVisible();
});

test('local summary counts only selected items and reports an interrupted batch', async () => {
  const plan = {items: items.map(({key}) => ({id:key, files:[{name:key}], keepers:['keep']}))};
  const results = {old:{state:'moved', files:[]}, a:{state:'moved', files:[]}, b:{state:'needs reconciliation', files:[]}};
  vi.stubGlobal('fetch', vi.fn(async url => response(url.endsWith('local-plan') ? plan : results)));
  render(<CullActions mode="local" batch="test" units={units} onClose={vi.fn()} />);
  fireEvent.click(await screen.findByText('Move selected to Trash'));
  expect(await screen.findByText('1 of 3 in macOS Trash')).toBeVisible();
  expect(screen.getByText('1 unconfirmed · 1 not processed')).toBeVisible();
});
