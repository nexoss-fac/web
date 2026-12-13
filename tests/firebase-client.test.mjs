import { createServer } from 'node:http';
import { once } from 'node:events';
import assert from 'node:assert/strict';
import test from 'node:test';
import { initializeApp, deleteApp } from 'firebase/app';
import {
  connectAuthEmulator,
  getAuth,
  GoogleAuthProvider,
  signInWithEmailAndPassword,
  signOut,
} from 'firebase/auth';

test('the public Firebase SDK signs in and out against a local-only test endpoint', async (t) => {
  const projectId = 'demo-nexoss-sdk';
  const email = 'test-user@example.invalid';
  const uid = 'synthetic-nexoss-user';
  const now = Math.floor(Date.now() / 1000);
  const claims = { aud: projectId, sub: uid, iat: now, exp: now + 3600, auth_time: now,
    iss: `https://securetoken.google.com/${projectId}`, email };
  const encode = (object) => Buffer.from(JSON.stringify(object)).toString('base64url');
  const idToken = `${encode({ alg: 'none', typ: 'JWT' })}.${encode(claims)}.`;
  const requests = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString() || '{}');
    const path = new URL(req.url, 'http://localhost').pathname;
    requests.push({ method: req.method, path, email: body.email });
    res.setHeader('Content-Type', 'application/json');
    if (path.endsWith('/accounts:signInWithPassword')) {
      res.end(JSON.stringify({ localId: uid, email, idToken, refreshToken: 'dummy-local-refresh', expiresIn: '3600' }));
    } else if (path.endsWith('/accounts:lookup')) {
      res.end(JSON.stringify({ users: [{ localId: uid, email, emailVerified: true,
        providerUserInfo: [{ providerId: 'password', email, rawId: email }] }] }));
    } else {
      res.writeHead(404).end(JSON.stringify({ error: { message: 'UNEXPECTED_LOCAL_TEST_REQUEST' } }));
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const app = initializeApp({ apiKey: 'fake-local-key', projectId }, 'nexoss-sdk-smoke');
  t.after(() => deleteApp(app));
  const auth = getAuth(app);
  connectAuthEmulator(auth, `http://127.0.0.1:${server.address().port}`, { disableWarnings: true });
  assert.equal(new GoogleAuthProvider().providerId, 'google.com');
  const result = await signInWithEmailAndPassword(auth, email, 'test-only-password');
  assert.equal(result.user.uid, uid);
  assert.equal(result.user.emailVerified, true);
  assert.equal(await result.user.getIdToken(), idToken);
  await signOut(auth);
  assert.equal(auth.currentUser, null);
  assert.ok(requests.some((request) => request.method === 'POST' &&
    request.path.endsWith('/accounts:signInWithPassword') && request.email === email));
});
