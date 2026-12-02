import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const entry = fileURLToPath(new URL('./field.mjs', import.meta.url));
const caseFile = fileURLToPath(new URL('./inputs/case.json', import.meta.url));

function run(args, options = {}) {
  return spawnSync(process.execPath, [entry, ...args], { encoding: 'utf8', ...options });
}

function ok(args) {
  const got = run(args);
  assert.equal(got.status, 0, got.stderr);
  return JSON.parse(got.stdout);
}

test('现场端：登记新房间、试声、实做及恢复，再查可交付频带', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'field-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'project.json');

  ok([file, 'init']);
  ok([file, 'add-room', 'home', 'low=4,high=4', 'door,plenum']);
  ok([file, 'add-zone', 'home', 'A']);
  ok([file, 'set-background', 'door', '0', '1']);
  ok([file, 'set-background', 'plenum', '0', '1']);
  ok([file, 'mount', 'm1', 'door']);
  ok([file, 'mount', 'm2', 'plenum']);
  ok([file, 'add-burst', 'b1', 'A', '0', '5', 'low']);
  ok([file, 'observe', 'door', 'm1', '1', '2', 'low', '2', '3']);
  ok([file, 'observe', 'plenum', 'm2', '1', '2', 'low', '2', '3']);

  // 两条路径低频达标，高频未测 → 低频可交付，整道隔墙不可签
  let report = ok([file, 'report', 'home']);
  assert.deepEqual(report.deliverableBands, ['low']);
  assert.equal(report.signable, false);
  assert.deepEqual(report.mustSupplement, [
    { band: 'high', path: 'door', status: 'missing' },
    { band: 'high', path: 'plenum', status: 'missing' },
  ]);

  // 实做补缝后：门侧旧证据成为补缝前，低频不再可交付
  ok([file, 'repair', 'door', '6']);
  report = ok([file, 'report', 'home']);
  assert.deepEqual(report.deliverableBands, []);
  assert.ok(report.mustSupplement.some(m => m.band === 'low' && m.path === 'door' && m.status === 'preRepairOnly'));

  // 白天时段内预约复试，补测门侧低频
  ok([file, 'add-slot', 'd1', '8', '12', '1']);
  ok([file, 'add-burst', 'b2', 'A', '8', '12', 'low']);
  ok([file, 'trial', 'b2', '8']);
  ok([file, 'observe', 'door', 'm1', '9', '10', 'low', '2', '3']);
  report = ok([file, 'report', 'home']);
  assert.deepEqual(report.deliverableBands, ['low']);

  // 登记住户问询后可查快照
  ok([file, 'ask', 'home', '13']);
  const snaps = ok([file, 'snapshot']);
  assert.equal(snaps.length, 1);
  assert.deepEqual(snaps[0].report.deliverableBands, ['low']);

  // 项目文件写回为资料形态，可再次载入
  const saved = JSON.parse(await readFile(file, 'utf8'));
  assert.ok(Array.isArray(saved.observations));
  assert.ok(saved.events.some(e => e[0] === 'repairActual'));
});

test('现场端：临时封堵仅属检验状态，恢复通风后才能判断交付', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'field-damper-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'project.json');

  ok([file, 'init']);
  ok([file, 'add-room', 'home', 'low=4', 'plenum']);
  ok([file, 'add-zone', 'home', 'A']);
  ok([file, 'set-background', 'plenum', '0', '1']);
  ok([file, 'mount', 'm2', 'plenum']);
  ok([file, 'add-burst', 'b1', 'A', '0', '12', 'low']);
  ok([file, 'close-damper', 'plenum', '2']);
  ok([file, 'observe', 'plenum', 'm2', '3', '4', 'low', '1', '2']);
  // 封堵期间的好结果不能兑现承诺
  let report = ok([file, 'report', 'home']);
  assert.deepEqual(report.deliverableBands, []);
  assert.equal(report.bands.low.paths.plenum.status, 'inspectionOnly');
  // 恢复通风后复测达标才可交付
  ok([file, 'reopen', 'plenum', '5']);
  ok([file, 'observe', 'plenum', 'm2', '6', '7', 'low', '1', '2']);
  report = ok([file, 'report', 'home']);
  assert.deepEqual(report.deliverableBands, ['low']);
});

test('现场端：未停风不能恢复，错误退出并说明原因', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'field-error-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'project.json');
  ok([file, 'init']);
  ok([file, 'add-room', 'home', 'low=4', 'plenum']);
  const got = run([file, 'reopen', 'plenum', '5']);
  assert.equal(got.status, 1);
  assert.match(got.stderr, /未停风/);
});

test('现场端：直接查询案例资料的可交付频带与必须补证路径', () => {
  const report = ok([caseFile, 'report', 'home']);
  assert.deepEqual(report.deliverableBands, []);
  assert.deepEqual(report.mustSupplement, [
    { band: 'low', path: 'door', status: 'preRepairOnly' },
    { band: 'low', path: 'plenum', status: 'violated' },
    { band: 'high', path: 'door', status: 'missing' },
  ]);
  const other = ok([caseFile, 'report', 'other']);
  assert.deepEqual(other.deliverableBands, ['low']);
  const control = ok([caseFile, 'control']);
  assert.equal(control.ok, true);
  const plans = ok([caseFile, 'plan', 'home']);
  assert.equal(plans.length, 3);
  assert.ok(plans.every(p => p.options.length === 0));
});

test('现场端：从另一个工作目录启动仍可使用', async t => {
  const got = run([caseFile, 'report', 'other'], { cwd: tmpdir() });
  assert.equal(got.status, 0, got.stderr);
  assert.deepEqual(JSON.parse(got.stdout).deliverableBands, ['low']);
});
