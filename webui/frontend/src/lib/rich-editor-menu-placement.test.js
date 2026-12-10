import test from 'node:test';
import assert from 'node:assert/strict';
import { createMenuPlacementController, menuHeightOf, menuPositionFrom, menuWidthOf } from './rich-editor-menu-placement.js';

const SURFACE = { left: 0, top: 0, width: 800, height: 600 };

function geometry(overrides = {}) {
  return {
    caretFrom: 10,
    surface: SURFACE,
    menuWidth: 256,
    menuHeight: 200,
    coordsAtPos: (pos) => (pos === 10 ? { left: 100, top: 20, bottom: 36 } : { left: 92, top: 20, bottom: 36 }),
    ...overrides,
  };
}

test('menuPositionFrom ставит меню под каретку у якоря', () => {
  const position = menuPositionFrom({ ...geometry(), anchorPos: 9 });
  assert.deepEqual(position, { left: 92, top: 42, maxHeight: null });
});

test('якорь зажимается в [0, каретка]', () => {
  const seen = [];
  const coordsAtPos = (pos) => { seen.push(pos); return { left: 10, top: 0, bottom: 12 }; };
  menuPositionFrom({ ...geometry({ coordsAtPos }), anchorPos: -3 });
  assert.equal(seen[0], 0);
  seen.length = 0;
  menuPositionFrom({ ...geometry({ coordsAtPos }), anchorPos: 99 });
  assert.equal(seen[0], 10);
});

test('упавший замер даёт null, а не позицию', () => {
  const position = menuPositionFrom({
    ...geometry({ coordsAtPos: () => { throw new Error('detached'); } }),
    anchorPos: 9,
  });
  assert.equal(position, null);
});

test('menuWidthOf берёт нарисованную ширину или запасную; menuHeightOf — полную, не обрезанную', () => {
  assert.equal(menuWidthOf(300, 256), 300);
  assert.equal(menuWidthOf(0, 256), 256);
  assert.equal(menuWidthOf(undefined, 448), 448);
  assert.equal(menuHeightOf({ offsetHeight: 100, scrollHeight: 260 }), 260);
  assert.equal(menuHeightOf({ offsetHeight: 260, scrollHeight: 100 }), 260);
  assert.equal(menuHeightOf(null), 0);
  assert.equal(menuHeightOf(undefined), 0);
});

test('placeSlash вешает меню на слэш перед кареткой и обновляет состояние', () => {
  const placement = createMenuPlacementController();
  assert.deepEqual(placement.state.slash, { left: 0, top: 0 });
  const seen = [];
  placement.placeSlash(geometry({
    coordsAtPos: (pos) => { seen.push(pos); return pos === 10 ? { left: 100, top: 20, bottom: 36 } : { left: 92, top: 20, bottom: 36 }; },
  }));
  assert.equal(seen[0], 9);
  assert.deepEqual(placement.state.slash, { left: 92, top: 42, maxHeight: null });
});

test('placeWiki без диапазона или замера место не двигает; с диапазоном якорь — начало [[', () => {
  const placement = createMenuPlacementController();
  assert.deepEqual(placement.state.wiki, { left: 16, top: 56 });
  placement.placeWiki(null, geometry());
  assert.deepEqual(placement.state.wiki, { left: 16, top: 56 });
  placement.placeWiki({ from: 12 }, null);
  assert.deepEqual(placement.state.wiki, { left: 16, top: 56 });

  const seen = [];
  placement.placeWiki({ from: 12 }, geometry({
    coordsAtPos: (pos) => { seen.push(pos); return { left: 50, top: 20, bottom: 36 }; },
  }));
  assert.equal(seen[0], 10);
  assert.equal(placement.state.wiki.left, 50);
});

test('неудавшийся замер оставляет последнее место у обоих меню', () => {
  const placement = createMenuPlacementController();
  placement.placeSlash(geometry());
  const slash = placement.state.slash;
  placement.placeSlash(geometry({ coordsAtPos: () => { throw new Error('no layout'); } }));
  assert.equal(placement.state.slash, slash);
  placement.placeSlash(null);
  assert.equal(placement.state.slash, slash);

  placement.placeWiki({ from: 5 }, geometry());
  const wiki = placement.state.wiki;
  placement.placeWiki({ from: 5 }, geometry({ coordsAtPos: () => { throw new Error('no layout'); } }));
  assert.equal(placement.state.wiki, wiki);
});
