import test from 'node:test';
import assert from 'node:assert/strict';
import { createPropertyPanelController } from './property-panels.js';

function makeController() {
  const calls = [];
  const controller = createPropertyPanelController({
    onBeforeClose: (panel) => calls.push(['beforeClose', panel]),
    onClose: (panel, restoreFocus) => calls.push(['close', panel, restoreFocus]),
  });
  return { controller, calls };
}

test('toggle открывает, повторный toggle того же закрывает с возвратом фокуса', () => {
  const { controller, calls } = makeController();
  assert.equal(controller.current, null);
  controller.toggle('tags');
  assert.equal(controller.current, 'tags');
  controller.toggle('tags');
  assert.equal(controller.current, null);
  assert.deepEqual(calls, [
    ['beforeClose', 'tags'],
    ['close', 'tags', true],
  ]);
});

test('смена панели сначала закрывает прежнюю через хук, затем открывает новую', () => {
  const { controller, calls } = makeController();
  controller.toggle('due');
  controller.toggle('related');
  assert.equal(controller.current, 'related');
  assert.deepEqual(calls, [
    ['beforeClose', 'due'],
    ['close', 'due', false],
  ]);
});

test('close без открытой панели ничего не зовёт и возвращает null', () => {
  const { controller, calls } = makeController();
  assert.equal(controller.close(), null);
  assert.equal(controller.escape(), null);
  assert.deepEqual(calls, []);
});

test('escape закрывает панель с намерением вернуть фокус', () => {
  const { controller, calls } = makeController();
  controller.toggle('export');
  const intent = controller.escape();
  assert.deepEqual(intent, { panel: 'export', restoreFocus: true });
  assert.equal(controller.current, null);
  assert.deepEqual(calls, [
    ['beforeClose', 'export'],
    ['close', 'export', true],
  ]);
});

test('pressOutside закрывает только снаружи и не на якоре панели', () => {
  const { controller } = makeController();
  assert.equal(controller.pressOutside({ insidePanel: false, onAnchor: false }), false);
  controller.toggle('due');
  assert.equal(controller.pressOutside({ insidePanel: true, onAnchor: false }), false);
  assert.equal(controller.current, 'due');
  assert.equal(controller.pressOutside({ insidePanel: false, onAnchor: true }), false);
  assert.equal(controller.pressOutside({ insidePanel: false, onAnchor: false }), true);
  assert.equal(controller.current, null);
});

test('reset забывает панель без хуков (смена заметки не коммитит ввод)', () => {
  const { controller, calls } = makeController();
  controller.toggle('due');
  controller.reset();
  assert.equal(controller.current, null);
  assert.deepEqual(calls, []);
});

test('подписка получает каждое состояние и отписка останавливает', () => {
  const { controller } = makeController();
  const seen = [];
  const unsubscribe = controller.subscribe((panel) => seen.push(panel));
  controller.toggle('color');
  controller.toggle('color');
  unsubscribe();
  controller.toggle('tags');
  assert.deepEqual(seen, [null, 'color', null]);
});
