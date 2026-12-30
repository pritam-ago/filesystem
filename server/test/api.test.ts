// Runs against a live server, so start one first: see "Tests" in the README.
import assert from 'node:assert/strict';
import { before, test } from 'node:test';

const API = process.env.API_URL || 'http://localhost:3000/api';

interface Account {
  id: string;
  token: string;
}

const signUp = async (name: string): Promise<Account> => {
  const username = `${name}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const credentials = { username, email: `${username}@example.com`, password: 'a-test-password' };
  const post = (path: string) =>
    fetch(`${API}/auth/${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(credentials),
    });

  assert.equal((await post('signup')).status, 201);
  const { token, user } = await (await post('login')).json();
  return { id: user.id, token };
};

const call = (account: Account, path: string, body?: unknown) =>
  fetch(`${API}/files/${path}`, {
    method: body ? 'POST' : 'GET',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${account.token}` },
    body: body ? JSON.stringify(body) : undefined,
  });

const sendChunk = (account: Account, key: string, uploadId: string, contents: string) => {
  const form = new FormData();
  form.append('uploadId', uploadId);
  form.append('key', key);
  form.append('partNumber', '1');
  form.append('chunk', new Blob([contents]));
  return fetch(`${API}/files/upload/chunk`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${account.token}` },
    body: form,
  });
};

/** The same three calls the web app makes. */
const upload = async (account: Account, folder: string, fileName: string, contents: string) => {
  const started = await call(account, 'upload/initiate', { fileName, folder, contentType: 'text/plain' });
  const { uploadId, key } = await started.json();
  const part = await (await sendChunk(account, key, uploadId, contents)).json();
  const done = await call(account, 'upload/complete', { uploadId, key, parts: [part] });
  assert.equal(done.status, 200);
  return key as string;
};

const read = async (account: Account, key: string) =>
  call(account, `download-file?key=${encodeURIComponent(key)}`);

let ada: Account;
let eve: Account;

before(async () => {
  [ada, eve] = await Promise.all([signUp('ada'), signUp('eve')]);
});

test('an account can read back what it uploaded', async () => {
  const key = await upload(ada, 'documents', 'mine.txt', 'hello');
  const res = await read(ada, key);
  assert.equal(res.status, 200);
  assert.equal(await res.text(), 'hello');
});

test('another account cannot read, link to, rename or delete it', async () => {
  const key = await upload(ada, 'documents', 'private.txt', 'secret');

  assert.equal((await read(eve, key)).status, 403);
  assert.equal((await call(eve, `signed-url?key=${encodeURIComponent(key)}`)).status, 403);
  assert.equal((await call(eve, 'rename', { key, newName: 'taken.txt', isFolder: false })).status, 403);
  assert.equal((await call(eve, 'delete', { key, isFolder: false })).status, 403);
  assert.equal((await call(eve, 'delete', { key: `users/${ada.id}/`, isFolder: true })).status, 403);

  assert.equal(await (await read(ada, key)).text(), 'secret');
});

test('another account cannot write into it', async () => {
  const started = await call(ada, 'upload/initiate', { fileName: 'open.txt', folder: 'documents' });
  const { uploadId, key } = await started.json();
  assert.equal((await sendChunk(eve, key, uploadId, 'planted')).status, 403);
  assert.equal((await call(eve, 'upload/complete', { uploadId, key, parts: [] })).status, 403);
});

test('a folder key without its trailing slash does not match a sibling', async () => {
  const kept = await upload(ada, 'trip-photos', 'keep.txt', 'keep');
  await upload(ada, 'trip', 'gone.txt', 'gone');
  assert.equal((await call(ada, 'delete', { key: `users/${ada.id}/trip`, isFolder: true })).status, 200);
  assert.equal(await (await read(ada, kept)).text(), 'keep');
});

test('a key that is missing or not a string is refused', async () => {
  assert.equal((await call(ada, 'delete', { isFolder: false })).status, 400);
  assert.equal((await call(ada, 'delete', { key: { a: 1 }, isFolder: false })).status, 400);
});

test('names with spaces and accents survive a rename', async () => {
  const key = await upload(ada, 'documents', 'plan.txt', 'plan');
  const renamed = await call(ada, 'rename', { key, newName: 'été 100% plan.txt', isFolder: false });
  assert.equal(renamed.status, 200);

  const newKey = `users/${ada.id}/documents/été 100% plan.txt`;
  assert.equal(await (await read(ada, newKey)).text(), 'plan');

  // Renaming again reads from the accented key, which is where it can fail.
  assert.equal((await call(ada, 'rename', { key: newKey, newName: 'plan.txt', isFolder: false })).status, 200);
  assert.equal(await (await read(ada, key)).text(), 'plan');
});

test('a folder ZIP keeps subfolders, so files with the same name both survive', async () => {
  await upload(ada, 'project/one', 'notes.txt', 'one');
  await upload(ada, 'project/two', 'notes.txt', 'two');
  const res = await call(ada, `download/${encodeURIComponent('project')}`);
  assert.equal(res.status, 200);
  const names = Buffer.from(await res.arrayBuffer()).toString('latin1');
  assert.ok(names.includes('one/notes.txt'), 'one/notes.txt is missing');
  assert.ok(names.includes('two/notes.txt'), 'two/notes.txt is missing');
});

test('an empty file uploads', async () => {
  const key = await upload(ada, 'documents', 'empty.txt', '');
  assert.equal(await (await read(ada, key)).text(), '');
});

test('a rename never replaces or loses a file', async () => {
  const first = await upload(ada, 'names', 'first.txt', 'first');
  const second = await upload(ada, 'names', 'second.txt', 'second');

  assert.equal((await call(ada, 'rename', { key: first, newName: 'second.txt', isFolder: false })).status, 409);
  assert.equal((await call(ada, 'rename', { key: first, newName: 'first.txt', isFolder: false })).status, 409);

  assert.equal(await (await read(ada, first)).text(), 'first');
  assert.equal(await (await read(ada, second)).text(), 'second');
});

test('a folder name may contain a percent sign, but not climb out of the account', async () => {
  assert.equal((await call(ada, 'folder', { folderPath: '100% done' })).status, 201);
  assert.equal((await call(ada, 'folder', { folderPath: `../${eve.id}/planted` })).status, 400);
});
