const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { launchRepository, task } = require('./electron-ui-helpers.cjs');

process.env.LOOP_UI_TEST_HIDDEN = '1';

(async () => {
  const run = await launchRepository({ tasks: [task('cleanup-fixture')] }, 'widget-quit-guard');
  const child = run.app.process();
  try {
    const prevented = await run.app.evaluate(({ app }) => {
      let calls = 0;
      app.on('before-quit', event => { calls++; event.preventDefault(); });
      app.quit();
      return calls;
    });
    assert.equal(prevented, 1, 'the synthetic quit guard keeps the Electron application running');
    assert.equal(child.exitCode, null);
  } finally {
    await run.close({ force: true });
  }
  assert.equal(child.exitCode, 0);
  await assert.rejects(fs.access(run.profile), { code: 'ENOENT' });
  console.log('PASS a blocked graceful quit cannot hang cleanup or leave an isolated Electron process');
})().catch(error => { console.error(error); process.exitCode = 1; });
