import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import {
  addObservation,
  appendEvent,
  checkControl,
  createProject,
  deriveControl,
  evaluate,
  fullyContested,
  lintProject,
  pendingTickets,
  planRetests,
  snapshots,
  toJSON,
} from './src/project.mjs';
import { judgeLevel, subtractBackground } from './src/intervals.mjs';

const caseData = JSON.parse(await readFile(new URL('./inputs/case.json', import.meta.url)));

function baseProject(overrides = {}) {
  return {
    rooms: { r: { bands: { low: 4 }, paths: ['p'] } },
    bursts: [{ id: 'b1', source: 'S', span: [0, 10], band: 'low' }],
    observations: [],
    background: { p: [0, 1] },
    events: [],
    daySlots: [],
    mounts: { m: 'p' },
    zones: { r: { feeds: ['S'] } },
    ...overrides,
  };
}

/* ---------------- 区间运算 ---------------- */

test('扣背景保留区间不确定性', () => {
  assert.deepEqual(subtractBackground([5, 7], [0, 1]), [4, 7]);
  assert.deepEqual(subtractBackground([0, 1], [2, 3]), [0, 0]);
  assert.equal(judgeLevel([1, 3], 4), 'conform');
  assert.equal(judgeLevel([5, 7], 4), 'violate');
  assert.equal(judgeLevel([3, 6], 4), 'uncertain');
});

/* ---------------- 案例：整体结论 ---------------- */

test('案例：home 低频因门侧补缝前证据与吊顶旁路不可交付', () => {
  const report = evaluate(createProject(caseData), 'home');
  assert.deepEqual(report.deliverableBands, []);
  assert.equal(report.signable, false);
  assert.deepEqual(report.mustSupplement, [
    { band: 'low', path: 'door', status: 'preRepairOnly' },
    { band: 'low', path: 'plenum', status: 'violated' },
    { band: 'high', path: 'door', status: 'missing' },
  ]);
  // 吊顶旁路仍不能排除：恢复通风后的净区间 [5,7] 超过承诺 4
  const plenum = report.bands.low.paths.plenum;
  assert.equal(plenum.status, 'violated');
  assert.deepEqual(report.bands.low.unexcluded, ['plenum']);
  const afterReopen = plenum.items.find(i => i.span[0] === 11);
  assert.deepEqual(afterReopen.net, [5, 7]);
  assert.equal(afterReopen.verdict, 'violate');
  // 高频经吊顶路径达标，但门侧没有任何高频证据
  assert.equal(report.bands.high.paths.plenum.status, 'conform');
  assert.equal(report.bands.high.paths.door.status, 'missing');
});

test('案例：补缝前与仅检验状态的证据被保留但不作交付依据', () => {
  const report = evaluate(createProject(caseData), 'home');
  // 门侧低频结果（确认关门时取得）保留为补缝前证据
  assert.equal(report.keptPreRepair.length, 1);
  assert.equal(report.keptPreRepair[0].path, 'door');
  assert.deepEqual(report.keptPreRepair[0].span, [1, 2]);
  assert.equal(report.keptPreRepair[0].verdict, 'conform');
  // 临时堵住通风口期间的好结果仅属检验状态
  assert.equal(report.inspectionOnly.length, 1);
  assert.deepEqual(report.inspectionOnly[0].span, [8, 10]);
  assert.equal(report.inspectionOnly[0].verdict, 'conform');
  // 门与吊顶同时发声的窗口被排除，不下结论
  assert.equal(report.excluded.length, 1);
  assert.equal(report.excluded[0].reason, 'contested');
  assert.deepEqual(report.excluded[0].span, [2, 3]);
  assert.deepEqual(new Set(report.excluded[0].rivals), new Set(['A', 'B']));
});

test('案例：独立住户 other 的结果经证且不受 home 影响', () => {
  const report = evaluate(createProject(caseData), 'other');
  assert.deepEqual(report.deliverableBands, ['low']);
  assert.equal(report.signable, true);
  assert.deepEqual(report.mustSupplement, []);
  const item = report.bands.low.paths.north.items[0];
  assert.deepEqual(item.bursts, ['sN']);
  assert.deepEqual(item.net, [0, 2]);
});

test('案例：ask 快照随证据与事件演进', () => {
  const snaps = snapshots(createProject(caseData));
  assert.equal(snaps.length, 3);
  // 时刻 3：补缝尚未实做，门侧低频仍是当前证据；吊顶只有竞争窗口
  const early = snaps[0].report;
  assert.equal(early.at, 3);
  assert.equal(early.bands.low.paths.door.status, 'conform');
  assert.equal(early.bands.low.paths.plenum.status, 'contested');
  assert.equal(early.bands.high.paths.door.status, 'missing');
  // 时刻 13：门侧证据已属补缝前，吊顶旁路超标
  const late = snaps[1].report;
  assert.equal(late.bands.low.paths.door.status, 'preRepairOnly');
  assert.equal(late.bands.low.paths.plenum.status, 'violated');
  // 独立住户可交付
  assert.deepEqual(snaps[2].report.deliverableBands, ['low']);
});

test('案例：control 自检对照一致', () => {
  const project = createProject(caseData);
  const derived = deriveControl(project);
  assert.equal(derived.unrelated, 'north');
  assert.equal(derived.withoutCompetingBurst, 's2');
  assert.equal(derived.stableMount, 'm3');
  const check = checkControl(project);
  assert.equal(check.ok, true);
  assert.deepEqual(check.mismatches, []);
});

/* ---------------- 归因规则 ---------------- */

test('总声级相同的试次按频带区分', () => {
  const project = createProject({
    rooms: { r: { bands: { low: 4, high: 4 }, paths: ['p'] } },
    bursts: [
      { id: 'bL', source: 'S', span: [0, 4], band: 'low' },
      { id: 'bH', source: 'S', span: [0, 4], band: 'high' },
    ],
    observations: [
      ['p', 'm', 1, 2, 'low', [3, 3]],
      ['p', 'm', 1, 2, 'high', [3, 3]],
    ],
    background: { p: [0, 0] },
    events: [],
    daySlots: [],
    mounts: { m: 'p' },
    zones: { r: { feeds: ['S'] } },
  });
  const report = evaluate(project, 'r');
  assert.deepEqual(report.bands.low.paths.p.items[0].bursts, ['bL']);
  assert.deepEqual(report.bands.high.paths.p.items[0].bursts, ['bH']);
  assert.deepEqual(report.deliverableBands.sort(), ['high', 'low']);
});

test('其他房间同一刻的脉冲不干扰本区归因', () => {
  const project = createProject(caseData);
  const report = evaluate(project, 'home', 3);
  // sN 与 s1 同频带同时刻，但属于 other 的 feeds 组
  assert.deepEqual(report.bands.low.paths.door.items[0].bursts, ['s1']);
});

test('竞争声源使区间无法归因，半开边界不算竞争', () => {
  const project = createProject(baseProject({
    bursts: [
      { id: 'b1', source: 'S', span: [0, 4], band: 'low' },
      { id: 'b2', source: 'T', span: [2, 6], band: 'low' },
    ],
    zones: { r: { feeds: ['S', 'T'] } },
    observations: [
      ['p', 'm', 0, 2, 'low', [2, 3]],
      ['p', 'm', 3, 4, 'low', [2, 3]],
    ],
  }));
  const report = evaluate(project, 'r');
  const path = report.bands.low.paths.p;
  assert.equal(path.items.length, 1);
  assert.deepEqual(path.items[0].span, [0, 2]);
  assert.equal(path.excluded.length, 1);
  assert.equal(path.excluded[0].reason, 'contested');
  // b1、b2 都还有各自干净的区间，不属于“完全没有可归因区间”
  assert.equal(fullyContested(project, project.bursts[0]), false);
  assert.equal(fullyContested(project, project.bursts[1]), false);
});

test('没有覆盖观测窗口的试声时观测不可用', () => {
  const project = createProject(baseProject({
    observations: [['p', 'm', 20, 21, 'low', [2, 3]]],
  }));
  const report = evaluate(project, 'r');
  assert.equal(report.bands.low.paths.p.status, 'unusable');
  assert.equal(report.excluded[0].reason, 'no-source');
});

test('净区间跨承诺值时结论为 uncertain，需补证', () => {
  const project = createProject(baseProject({
    background: { p: [1, 2] },
    observations: [['p', 'm', 1, 2, 'low', [5, 7]]],
  }));
  const report = evaluate(project, 'r');
  assert.deepEqual(report.bands.low.paths.p.items[0].net, [3, 6]);
  assert.equal(report.bands.low.paths.p.status, 'uncertain');
  assert.deepEqual(report.deliverableBands, []);
  assert.deepEqual(report.mustSupplement, [{ band: 'low', path: 'p', status: 'uncertain' }]);
});

/* ---------------- 通风状态与补缝 ---------------- */

test('封堵期间结果仅属检验状态，恢复通风后才能判断交付', () => {
  const events = [
    ['closeDamper', 'p', 2],
    ['reopen', 'p', 5],
  ];
  const onlyInspection = createProject(baseProject({
    events,
    observations: [['p', 'm', 2, 4, 'low', [1, 2]]],
  }));
  const before = evaluate(onlyInspection, 'r');
  assert.equal(before.bands.low.paths.p.status, 'inspectionOnly');
  assert.deepEqual(before.deliverableBands, []);
  // 恢复通风后取得交付证据
  const project = createProject(baseProject({
    events,
    observations: [
      ['p', 'm', 2, 4, 'low', [1, 2]],
      ['p', 'm', 6, 8, 'low', [1, 2]],
    ],
  }));
  const report = evaluate(project, 'r');
  assert.equal(report.bands.low.paths.p.status, 'conform');
  assert.deepEqual(report.deliverableBands, ['low']);
  assert.equal(report.inspectionOnly.length, 1);
});

test('观测窗口跨过通风状态变化时被排除', () => {
  const project = createProject(baseProject({
    events: [['closeDamper', 'p', 2], ['reopen', 'p', 5]],
    observations: [['p', 'm', 4, 6, 'low', [1, 2]]],
  }));
  const report = evaluate(project, 'r');
  assert.equal(report.excluded[0].reason, 'damper-mixed');
  assert.equal(report.bands.low.paths.p.status, 'unusable');
});

test('实做补缝使旧证据成为补缝前，且只影响本路径', () => {
  const project = createProject(caseData);
  const report = evaluate(project, 'home');
  // 门在 7 实做：门侧 [1,2] 成为补缝前
  assert.equal(report.bands.low.paths.door.items[0].currency, 'preRepair');
  // 补缝是按路径局部的：吊顶 [4,6] 高频证据仍是当前证据
  const plenumHigh = report.bands.high.paths.plenum.items[0];
  assert.equal(plenumHigh.currency, 'current');
  assert.equal(report.bands.high.paths.plenum.status, 'conform');
});

test('观测窗口跨过实做补缝时被排除', () => {
  const project = createProject(baseProject({
    events: [['repairActual', 'p', 5]],
    observations: [['p', 'm', 4, 6, 'low', [1, 2]]],
  }));
  const report = evaluate(project, 'r');
  assert.equal(report.excluded[0].reason, 'crosses-repair');
  assert.equal(report.bands.low.paths.p.status, 'unusable');
});

test('修缝 ticket 未实做时不改变结论，实做后不再挂起', () => {
  const withTicket = createProject(baseProject({
    events: [['repairTicket', 'p', 3]],
    observations: [['p', 'm', 1, 2, 'low', [1, 2]]],
  }));
  const plain = createProject(baseProject({
    observations: [['p', 'm', 1, 2, 'low', [1, 2]]],
  }));
  assert.deepEqual(evaluate(withTicket, 'r').bands, evaluate(plain, 'r').bands);
  assert.deepEqual(pendingTickets(withTicket, 'r'), [{ path: 'p', t: 3 }]);
  const done = createProject(baseProject({
    events: [['repairTicket', 'p', 3], ['repairActual', 'p', 5]],
    observations: [['p', 'm', 1, 2, 'low', [1, 2]]],
  }));
  assert.deepEqual(pendingTickets(done, 'r'), []);
});

/* ---------------- 台架（探头位置） ---------------- */

test('探头移位后旧观测只作当时路径的证据', () => {
  const project = createProject({
    rooms: { r: { bands: { low: 4 }, paths: ['p1', 'p2'] } },
    bursts: [{ id: 'b1', source: 'S', span: [0, 10], band: 'low' }],
    observations: [
      ['p1', 'm', 1, 2, 'low', [2, 2]],
      ['p2', 'm', 6, 7, 'low', [2, 2]],
    ],
    background: { p1: [0, 0], p2: [0, 0] },
    events: [],
    daySlots: [],
    mounts: { m: [['p1', 0, 5], ['p2', 5, null]] },
    zones: { r: { feeds: ['S'] } },
  });
  const report = evaluate(project, 'r');
  assert.equal(report.bands.low.paths.p1.status, 'conform');
  assert.equal(report.bands.low.paths.p2.status, 'conform');
  assert.deepEqual(report.deliverableBands, ['low']);
});

test('记录路径与当时台架位置不一致时拒绝登记', () => {
  assert.throws(() => createProject({
    rooms: { r: { bands: { low: 4 }, paths: ['p1', 'p2'] } },
    bursts: [],
    observations: [['p2', 'm', 1, 2, 'low', [2, 2]]],
    background: { p1: [0, 0], p2: [0, 0] },
    events: [],
    daySlots: [],
    mounts: { m: [['p1', 0, 5], ['p2', 5, null]] },
    zones: { r: { feeds: ['S'] } },
  }), /台架位置/);
});

test('观测窗口跨过台架变更时探头位置不确定', () => {
  assert.throws(() => createProject({
    rooms: { r: { bands: { low: 4 }, paths: ['p1', 'p2'] } },
    bursts: [],
    observations: [['p1', 'm', 4, 6, 'low', [2, 2]]],
    background: { p1: [0, 0], p2: [0, 0] },
    events: [],
    daySlots: [],
    mounts: { m: [['p1', 0, 5], ['p2', 5, null]] },
    zones: { r: { feeds: ['S'] } },
  }), /没有确定的台架位置/);
});

/* ---------------- 复试组合与白天时段 ---------------- */

test('案例：白天时段已约满时必须另约', () => {
  const project = createProject(caseData);
  const plans = planRetests(project, 'home');
  assert.equal(plans.length, 3);
  for (const plan of plans) {
    assert.equal(plan.options.length, 0);
    assert.match(plan.note, /白天/);
  }
});

test('复试组合：同频带、本区声源、落入有容量的白天时段', () => {
  const project = createProject(baseProject({
    daySlots: [{ id: 'd1', span: [8, 12], capacity: 1 }],
    bursts: [{ id: 'b1', source: 'S', span: [8, 12], band: 'low' }],
  }));
  const plans = planRetests(project, 'r');
  assert.equal(plans.length, 1);
  assert.deepEqual(plans[0].options, [{ burst: 'b1', slot: 'd1', span: [8, 12], clean: true }]);
  // 预约后容量耗尽，需另选组合
  appendEvent(project, { type: 'trial', burst: 'b1', t: 8 });
  assert.equal(planRetests(project, 'r')[0].options.length, 0);
  assert.throws(() => appendEvent(project, { type: 'trial', burst: 'b1', t: 9 }), /容量已满/);
});

test('试声必须落入白天时段', () => {
  const project = createProject(baseProject({
    daySlots: [{ id: 'd1', span: [8, 12], capacity: 1 }],
    bursts: [{ id: 'b1', source: 'S', span: [0, 4], band: 'low' }],
  }));
  assert.throws(() => appendEvent(project, { type: 'trial', burst: 'b1', t: 8 }), /没有可容纳的白天时段/);
});

test('补缝实做后可重新选择复试组合', () => {
  const project = createProject(baseProject({
    daySlots: [{ id: 'd1', span: [8, 12], capacity: 1 }],
    bursts: [
      { id: 'b0', source: 'S', span: [0, 4], band: 'low' },
      { id: 'b1', source: 'S', span: [8, 12], band: 'low' },
    ],
    observations: [['p', 'm', 1, 2, 'low', [1, 2]]],
  }));
  // 补缝前：低频已达标，无需补证
  assert.equal(planRetests(project, 'r').length, 0);
  // 实做补缝后：旧证据成为补缝前，需要复试
  appendEvent(project, { type: 'repairActual', path: 'p', t: 5 });
  const plans = planRetests(project, 'r');
  assert.equal(plans.length, 1);
  assert.equal(plans[0].status, 'preRepairOnly');
  assert.equal(plans[0].options.length, 1);
});

/* ---------------- 校验与接线 ---------------- */

test('结构问题在登记时报错', () => {
  assert.throws(() => createProject(baseProject({ bursts: [{ id: 'b', source: 'S', span: [2, 2], band: 'low' }] })), /时段/);
  assert.throws(() => createProject(baseProject({ observations: [['p', 'm', 1, 2, 'low', [3, 2]]] })), /声级区间/);
  assert.throws(() => createProject(baseProject({
    bursts: [
      { id: 'b', source: 'S', span: [0, 1], band: 'low' },
      { id: 'b', source: 'S', span: [1, 2], band: 'low' },
    ],
  })), /重复/);
  assert.throws(() => createProject(baseProject({ observations: [['p', 'x', 1, 2, 'low', [1, 2]]] })), /台架/);
  assert.throws(() => createProject(baseProject({ observations: [['q', 'm', 1, 2, 'low', [1, 2]]] })), /未登记/);
  assert.throws(() => createProject(baseProject({
    rooms: {
      r1: { bands: { low: 4 }, paths: ['p'] },
      r2: { bands: { low: 4 }, paths: ['p'] },
    },
  })), /同时登记/);
  assert.throws(() => createProject(baseProject({ events: [['reopen', 'p', 3]] })), /未停风/);
  assert.throws(() => createProject(baseProject({
    events: [['closeDamper', 'p', 2], ['closeDamper', 'p', 3]],
  })), /已处于停风/);
  assert.throws(() => createProject(baseProject({ observations: [['p', 'm', 1, 2, 'low', [1, 2]]], background: {} })), /背景底噪/);
});

test('声源未接入区域属于接线提示，观测随之无法归因', () => {
  const project = createProject(baseProject({
    zones: { r: { feeds: ['X'] } },
    observations: [['p', 'm', 1, 2, 'low', [1, 2]]],
  }));
  const warnings = lintProject(project);
  assert.ok(warnings.some(w => /未接入任何区域/.test(w)));
  const report = evaluate(project, 'r');
  assert.equal(report.excluded[0].reason, 'no-source');
});

test('序列化往返后结论不变', () => {
  const project = createProject(caseData);
  const again = createProject(JSON.parse(JSON.stringify(toJSON(project))));
  assert.deepEqual(toJSON(again), toJSON(project));
  assert.deepEqual(evaluate(again, 'home'), evaluate(project, 'home'));
  assert.deepEqual(evaluate(again, 'other'), evaluate(project, 'other'));
});

test('登记观测时校验失败不写脏数据', () => {
  const project = createProject(baseProject());
  const before = project.observations.length;
  assert.throws(() => addObservation(project, ['q', 'm', 1, 2, 'low', [1, 2]]), /未登记/);
  assert.equal(project.observations.length, before);
});
