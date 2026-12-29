'use strict';
/*
 * Hotkey capture and skin management. Runs on plain node, no test framework.
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const source = fs.readFileSync(path.join(__dirname, '../src/settings/settings.js'), 'utf-8');

let pass = 0, fail = 0;
function check(name, cond) {
  if (cond) { pass++; console.log('  PASS  ' + name); }
  else { fail++; console.log('  FAIL  ' + name); }
}

function createElement() {
  return {
    children: [],
    dataset: {},
    listeners: {},
    classList: { add() {}, remove() {} },
    addEventListener(event, listener) { this.listeners[event] = listener; },
    append(...children) { this.children.push(...children); },
    appendChild(child) { this.children.push(child); return child; },
    set textContent(value) { this.text = value; this.children = []; },
    get textContent() { return this.text || ''; }
  };
}

console.log('\n[1] removing hotkey rows preserves the capture target');
for (const scenario of [
  { name: 'removing an earlier row keeps capture on the middle row', capture: 1, remove: 0, expected: 0 },
  { name: 'removing an earlier row keeps capture on the last row', capture: 2, remove: 0, expected: 1 },
  { name: 'removing the captured row cancels capture', capture: 1, remove: 1, expected: -1 },
  { name: 'removing a later row leaves capture unchanged', capture: 0, remove: 2, expected: 0 },
  { name: 'removing a row does not start capture', capture: -1, remove: 0, expected: -1 }
]) {
  const elements = new Map();
  const listeners = {};
  const document = {
    getElementById(id) {
      if (!elements.has(id)) elements.set(id, createElement());
      return elements.get(id);
    },
    createElement,
    querySelectorAll: () => []
  };
  const window = {
    addEventListener(event, listener) { listeners[event] = listener; },
    // Leave loading pending; add and edit rows through their UI event handlers.
    api: { getConfig: () => new Promise(() => {}) }
  };
  vm.runInNewContext(source, {
    document, window,
    Option: function (text, value) { this.text = text; this.value = value; }
  });

  const add = elements.get('hotkeyAdd');
  for (let i = 0; i < 3; i++) add.listeners.click();
  const list = elements.get('hotkeyList');
  listeners.keydown({ key: 'Escape', preventDefault() {}, stopPropagation() {} });
  if (scenario.capture >= 0) list.children[scenario.capture].children[1].listeners.click();

  list.children[scenario.remove].children[2].listeners.click();
  listeners.keydown({ key: 'q', ctrlKey: true, preventDefault() {}, stopPropagation() {} });

  check(scenario.name, list.children.length === 2 && list.children.every((row, index) =>
    row.children[1].textContent === (index === scenario.expected ? 'Ctrl+Q' : 'Not set')));
}

async function testSkinDeletion() {
  console.log('\n[2] skin deletion respects the result from disk');
  const mainSource = fs.readFileSync(path.join(__dirname, '../src/main.js'), 'utf-8');
  for (const ok of [false, true]) {
    for (const activeSkin of ['test-skin', 'other-skin']) {
      const handlers = {};
      const cfg = { activeSkin };
      let deletedId = null;
      let saves = 0;
      vm.runInNewContext(mainSource, {
        __dirname: path.join(__dirname, '../src'),
        require(request) {
          if (request === 'electron') return {
            app: { requestSingleInstanceLock: () => false, quit() {} },
            ipcMain: { handle(name, handler) { handlers[name] = handler; }, on() {} }
          };
          if (request === './config') return {
            load: () => cfg,
            save(patch) { saves++; return Object.assign(cfg, patch); }
          };
          if (request === './skins') return {
            deleteSkin(id) { deletedId = id; return ok; }
          };
          return require(request);
        }
      });

      const elements = new Map();
      let refreshes = 0;
      const context = {
        document: {
          getElementById(id) {
            if (!elements.has(id)) elements.set(id, createElement());
            return elements.get(id);
          },
          createElement,
          querySelectorAll: () => []
        },
        window: {
          addEventListener() {},
          api: {
            getConfig: () => new Promise(() => {}),
            toFileUrl: () => 'file:///test-skin.png',
            deleteSkin: (id) => handlers['delete-skin'](null, id)
          }
        },
        setTimeout: () => 1,
        clearTimeout() {}
      };
      vm.runInNewContext(source, context);
      const card = context.skinCard({ id: 'test-skin', name: 'Test' }, activeSkin,
        async () => { refreshes++; });
      await card.children[0].listeners.click({ stopPropagation() {} });

      const label = `delete ${ok ? 'succeeds' : 'fails'}, active skin is ${activeSkin}: `;
      const shouldClear = ok && activeSkin === 'test-skin';
      check(label + 'requests the selected skin', deletedId === 'test-skin');
      check(label + 'clears only a successfully deleted active skin',
        cfg.activeSkin === (shouldClear ? null : activeSkin) && saves === (shouldClear ? 1 : 0));
      check(label + 'refreshes only after success', refreshes === (ok ? 1 : 0));
      check(label + 'shows the actual result',
        elements.get('toast').textContent === (ok ? 'Skin removed.' : 'Could not remove skin.'));
    }
  }
}

async function testSkinImport() {
  console.log('\n[3] reimporting the active skin refreshes the duck');
  const mainSource = fs.readFileSync(path.join(__dirname, '../src/main.js'), 'utf-8');
  for (const outcome of ['success', 'failure', 'canceled']) {
    for (const activeSkin of ['test-skin', 'other-skin']) {
      const handlers = {};
      const messages = [];
      const cfg = { activeSkin, character: { emoji: '🦆' }, sound: { volume: 0.6 } };
      const result = outcome === 'success'
        ? { ok: true, id: 'test-skin', name: 'Updated' }
        : { ok: false, error: 'bad manifest' };
      const skin = { imagePath: 'updated.png', size: 130, phrases: ['Updated!'] };
      let imports = 0;
      const context = vm.createContext({
        __dirname: path.join(__dirname, '../src'),
        duckWindow: { webContents: { send(channel, payload) { messages.push({ channel, payload }); } } },
        require(request) {
          if (request === 'electron') return {
            app: { requestSingleInstanceLock: () => false, quit() {} },
            ipcMain: { handle(name, handler) { handlers[name] = handler; }, on() {} },
            dialog: { showOpenDialog: async () => ({
              canceled: outcome === 'canceled', filePaths: ['updated.rduck']
            }) }
          };
          if (request === './config') return { load: () => ({ ...cfg }) };
          if (request === './skins') return {
            importSkin(file) {
              check('imports the selected file', file === 'updated.rduck');
              imports++;
              return result;
            },
            getSkin: () => skin
          };
          return require(request);
        }
      });
      vm.runInContext(mainSource, context);
      vm.runInContext('duckWin = duckWindow;', context);

      const response = await handlers['import-skin']();

      const label = `import ${outcome}, active skin is ${activeSkin}: `;
      const shouldRefresh = outcome === 'success' && activeSkin === 'test-skin';
      check(label + 'returns the import result', outcome === 'canceled'
        ? response.ok === false && response.canceled === true : response === result);
      check(label + 'skips importing when canceled', imports === (outcome === 'canceled' ? 0 : 1));
      check(label + 'refreshes only a successfully replaced active skin',
        messages.length === (shouldRefresh ? 1 : 0));
      if (shouldRefresh) {
        check(label + 'sends the updated character and phrases', messages[0] &&
          messages[0].channel === 'config' && messages[0].payload.character.imagePath === skin.imagePath &&
          messages[0].payload.character.size === skin.size && messages[0].payload.phrases[0] === 'Updated!');
      }
      check(label + 'preserves the active selection', cfg.activeSkin === activeSkin);
    }
  }
}

function testHotkeyConflictNotice() {
  console.log('\n[4] hotkeys taken by another app are reported to the user');
  const mainSource = fs.readFileSync(path.join(__dirname, '../src/main.js'), 'utf-8');
  for (const scenario of [
    { name: 'no conflict shows nothing', taken: [], expected: [] },
    { name: 'one conflict names that combo', taken: ['Ctrl+Q'], expected: ['Ctrl+Q'] },
    { name: 'partial failure names only the failed combos', taken: ['Ctrl+Q', 'Alt+H'], expected: ['Ctrl+Q', 'Alt+H'] }
  ]) {
    const hotkeys = [
      { accel: 'Ctrl+Q', action: 'quack' },
      { accel: 'Ctrl+W', action: 'quack' },
      { accel: 'Alt+H', action: 'toggle-hide' }
    ];
    const registered = [];
    const notices = [];
    const context = vm.createContext({
      __dirname: path.join(__dirname, '../src'),
      require(request) {
        if (request === 'electron') return {
          app: { requestSingleInstanceLock: () => false, quit() {} },
          ipcMain: { handle() {}, on() {} },
          globalShortcut: {
            unregisterAll() {},
            register(accel) {
              if (scenario.taken.includes(accel)) return false;
              registered.push(accel);
              return true;
            }
          },
          Notification: function (opts) { this.show = () => notices.push(opts.body); }
        };
        if (request === './config') return { load: () => ({ hotkeys }) };
        if (request === './skins') return {};
        return require(request);
      }
    });
    vm.runInContext(mainSource, context);
    vm.runInContext('applyHotkeys();', context);

    const body = notices[0] || '';
    check(scenario.name + ': notice count', notices.length === (scenario.expected.length ? 1 : 0));
    check(scenario.name + ': message lists the failed combos',
      body === (scenario.expected.length
        ? `이 단축키는 이미 사용 중이라 등록되지 않았습니다: ${scenario.expected.join(', ')}` : ''));
    check(scenario.name + ': the rest stay registered',
      registered.length === hotkeys.length - scenario.taken.length);
  }
}

testSkinDeletion().then(testSkinImport).then(testHotkeyConflictNotice).then(() => {
  console.log(`\n${pass} passed, ${fail} failed\n`);
  process.exit(fail === 0 ? 0 : 1);
}).catch((e) => {
  console.error(e);
  process.exit(1);
});
