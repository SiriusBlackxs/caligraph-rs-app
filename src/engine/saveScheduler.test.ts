import assert from 'node:assert/strict';
import test from 'node:test';
import { createSaveScheduler } from './saveScheduler.ts';

function createFakeTimers() {
  let nextId = 1;
  const scheduled = new Map<number, () => void>();
  return {
    scheduled,
    setTimer(fn: () => void, _ms: number) {
      const id = nextId++;
      scheduled.set(id, fn);
      return id;
    },
    clearTimer(id: number) {
      scheduled.delete(id);
    },
    runAll() {
      const entries = [...scheduled.entries()];
      scheduled.clear();
      for (const [, fn] of entries) {
        fn();
      }
    },
  };
}

test('createSaveScheduler debounces multiple edits and saves latest snapshot', () => {
  const timers = createFakeTimers();
  const saved: string[] = [];
  const scheduler = createSaveScheduler<string>(
    (snap) => saved.push(snap),
    350,
    timers.setTimer,
    timers.clearTimer,
  );

  scheduler.schedule('v1');
  scheduler.schedule('v2');
  assert.equal(scheduler.hasPending(), true);
  assert.equal(timers.scheduled.size, 1);
  assert.deepEqual(saved, []);

  timers.runAll();
  assert.equal(scheduler.hasPending(), false);
  assert.deepEqual(saved, ['v2']);
});

test('createSaveScheduler flush persists immediately and is idempotent', () => {
  const timers = createFakeTimers();
  const saved: string[] = [];
  const scheduler = createSaveScheduler<string>(
    (snap) => saved.push(snap),
    350,
    timers.setTimer,
    timers.clearTimer,
  );

  assert.equal(scheduler.flush(), false);

  scheduler.schedule('latest');
  assert.equal(scheduler.flush(), true);
  assert.equal(timers.scheduled.size, 0);
  assert.equal(scheduler.hasPending(), false);
  assert.deepEqual(saved, ['latest']);

  assert.equal(scheduler.flush(), false);
  assert.deepEqual(saved, ['latest']);
});
