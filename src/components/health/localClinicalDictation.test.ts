import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createLocalClinicalDictation, DICTATION_LANGUAGES, EMPTY_DICTATION_STATE, NO_LOCAL_DICTATION,
  type LocalSpeechHost, type LocalSpeechRecognition,
} from './localClinicalDictation.ts';

function makeFixture(options: {
  availability?: (options: { langs: string[]; processLocally: true }) => Promise<string>;
  insecure?: boolean;
  disableLocalFlag?: boolean;
  startError?: boolean;
} = {}) {
  const calls = { constructed: 0, started: 0, stopped: 0, aborted: 0, queried: [] as string[] };
  class FakeRecognizer implements LocalSpeechRecognition {
    processLocally = false;
    lang = '';
    continuous = false;
    interimResults = true;
    maxAlternatives = 0;
    onresult: LocalSpeechRecognition['onresult'] = null;
    onerror: LocalSpeechRecognition['onerror'] = null;
    onend: LocalSpeechRecognition['onend'] = null;
    constructor() {
      calls.constructed++;
      if (options.disableLocalFlag) Reflect.deleteProperty(this, 'processLocally');
      recognition = this;
    }
    static async available(value: { langs: string[]; processLocally: true }) {
      assert.equal(value.processLocally, true);
      calls.queried.push(...value.langs);
      return options.availability ? options.availability(value) : 'available';
    }
    start() {
      if (options.startError) throw new Error('not available');
      assert.equal(this.processLocally, true);
      assert.equal(this.interimResults, false);
      calls.started++;
    }
    stop() { calls.stopped++; }
    abort() { calls.aborted++; }
  }
  let recognition: FakeRecognizer;
  const host: LocalSpeechHost = { isSecureContext: !options.insecure, SpeechRecognition: FakeRecognizer };
  let state = EMPTY_DICTATION_STATE;
  const controller = createLocalClinicalDictation(host, next => { state = next; });
  return { controller, calls, state: () => state, recognizer: () => recognition };
}

function result(transcript: string, isFinal = true) {
  return { isFinal, 0: { transcript } };
}

test('starts only after checking local Spanish packs; no pack is downloaded', async () => {
  const f = makeFixture({ availability: async ({ langs }) => langs[0] === 'es-MX' ? 'available' : 'downloadable' });
  await f.controller.start();
  assert.deepEqual(f.calls.queried, ['es-VE', 'es-MX']);
  assert.equal(f.calls.started, 1);
  assert.equal(f.recognizer().lang, 'es-MX');
  f.controller.destroy();
});

test('fails closed on insecure origins, old browsers, denied checks and absent packs', async () => {
  for (const f of [
    makeFixture({ insecure: true }),
    makeFixture({ disableLocalFlag: true }),
    makeFixture({ availability: async () => { throw new Error('denied'); } }),
    makeFixture({ availability: async () => 'downloadable' }),
    makeFixture({ startError: true }),
  ]) {
    await f.controller.start();
    assert.equal(f.calls.started, 0);
    assert.equal(f.state().notice, NO_LOCAL_DICTATION);
    assert.equal(f.state().phase, 'idle');
    f.controller.edit('Escrito a mano');
    assert.equal(f.controller.apply(), 'Escrito a mano');
  }
  const noSupport = makeFixture({ availability: async () => 'unavailable' });
  await noSupport.controller.start();
  assert.deepEqual(noSupport.calls.queried, [...DICTATION_LANGUAGES]);
});

test('stop retains final words for editing, and only explicit apply returns a draft', async () => {
  const f = makeFixture();
  const c = f.controller;
  c.edit('Nota previa.');
  await c.start();
  const r = f.recognizer();
  r.onresult?.({ resultIndex: 0, results: [result('Intermedio', false)] });
  assert.equal(f.state().draft, 'Nota previa.');
  r.onresult?.({ resultIndex: 0, results: [result('Primera frase')] });
  r.onresult?.({ resultIndex: 0, results: [result('Primera frase'), result('segunda frase')] });
  assert.equal(f.state().draft, 'Nota previa. Primera frase segunda frase');
  assert.equal(c.apply(), null);
  c.stop();
  assert.equal(f.calls.stopped, 1);
  assert.equal(c.apply(), null);
  r.onresult?.({ resultIndex: 2, results: [result('Primera frase'), result('segunda frase'), result('y cierre')] });
  r.onend?.();
  assert.equal(f.state().draft, 'Nota previa. Primera frase segunda frase y cierre');
  c.edit('  Texto corregido por la odontóloga.  ');
  assert.equal(c.apply(), 'Texto corregido por la odontóloga.');
  assert.deepEqual(f.state(), EMPTY_DICTATION_STATE);
});

test('discard aborts listening and rejects stale events from prior patient/context', async () => {
  const f = makeFixture();
  await f.controller.start();
  const oldResult = f.recognizer().onresult!;
  f.controller.discard();
  oldResult({ resultIndex: 0, results: [result('Evento obsoleto')] });
  assert.equal(f.calls.aborted, 1);
  assert.deepEqual(f.state(), EMPTY_DICTATION_STATE);
  assert.equal(f.controller.apply(), null);
});

test('cancel or destroy during asynchronous checks never starts listening', async () => {
  let resolveCheck: (value: string) => void = () => undefined;
  const availability = () => new Promise<string>(resolve => { resolveCheck = resolve; });
  for (const cancel of ['stop', 'discard', 'destroy'] as const) {
    const f = makeFixture({ availability });
    const start = f.controller.start();
    assert.equal(f.state().phase, 'checking');
    f.controller[cancel]();
    resolveCheck('available');
    await start;
    assert.equal(f.calls.started, 0);
  }
});

test('microphone failure keeps previous text and does not invoke any fallback', async () => {
  const f = makeFixture();
  f.controller.edit('Nota editable');
  await f.controller.start();
  f.recognizer().onerror?.({ error: 'not-allowed' });
  assert.equal(f.calls.started, 1);
  assert.equal(f.calls.aborted, 1);
  assert.match(f.state().notice, /micrófono/);
  assert.equal(f.controller.apply(), 'Nota editable');
});

test('only one clinical field can reserve the microphone in a tab', async () => {
  const first = makeFixture(), second = makeFixture();
  await first.controller.start();
  await second.controller.start();
  assert.equal(first.calls.started, 1);
  assert.equal(second.calls.started, 0);
  assert.match(second.state().notice, /otro campo/);
  first.controller.destroy();
  await second.controller.start();
  assert.equal(second.calls.started, 1);
  second.controller.destroy();
});
