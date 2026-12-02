/**
 * 隔声复测项目核心：登记、归因与结论。
 *
 * 语义要点：
 * - 试声 burst 的发声窗口按半开区间解释；观测只有完整落在某个试声窗口内、
 *   且窗口内只有唯一声源（同区域、同频带）时才可归因，否则只能排除。
 * - 其他房间（不同 zones.feeds 组）同一刻的脉冲互不干扰，独立组可同时记录。
 * - 从总量扣背景时保留区间不确定性；净区间跨承诺值时结论为 uncertain。
 * - 台架（探头位置）带适用窗口：探头移位后，旧观测只作当时那条传声路径的证据。
 * - closeDamper/reopen 是实际通风状态：封堵期间的好结果仅属检验状态，
 *   恢复通风后才能判断交付承诺。
 * - repairActual 是按路径局部的实做补缝：该路径此前的证据保留但标记为补缝前；
 *   repairTicket 尚未实做，不改变任何结论。
 */
import {
  containsSpan,
  coversPoint,
  isLevel,
  isSpan,
  judgeLevel,
  overlaps,
  subtractBackground,
} from './intervals.mjs';

const EVENT_TYPES = new Set(['ask', 'repairActual', 'repairTicket', 'closeDamper', 'reopen', 'trial']);

function ensure(condition, message) {
  if (!condition) throw new Error(message);
}

/* ---------------- 规范化 ---------------- */

function normSpan(value, label) {
  ensure(isSpan(value), `${label}：时段应为 [起, 止) 且起 < 止`);
  return [value[0], value[1]];
}

function normLevel(value, label) {
  ensure(isLevel(value), `${label}：声级区间应为 [低, 高] 且 0 ≤ 低 ≤ 高`);
  return [value[0], value[1]];
}

function normRoom(id, room, owner) {
  const label = `房间 ${id}`;
  ensure(room && typeof room === 'object' && !Array.isArray(room), `${label}：应为对象`);
  ensure(room.bands && typeof room.bands === 'object' && !Array.isArray(room.bands),
    `${label}：bands 应为对象（频带 → 承诺值）`);
  const bands = {};
  for (const [band, req] of Object.entries(room.bands)) {
    ensure(Number.isFinite(req) && req >= 0, `${label}：频带 ${band} 的承诺值应为非负有限数`);
    bands[band] = req;
  }
  ensure(Object.keys(bands).length > 0, `${label}：至少登记一个频带承诺`);
  ensure(Array.isArray(room.paths) && room.paths.length > 0, `${label}：paths 应为非空数组`);
  const paths = room.paths.map(p => {
    ensure(typeof p === 'string' && p, `${label}：路径名应为非空字符串`);
    ensure(!owner.has(p), `传声路径 ${p} 同时登记在 ${owner.get(p)} 与 ${id}`);
    owner.set(p, id);
    return p;
  });
  ensure(new Set(paths).size === paths.length, `${label}：路径重复`);
  return { bands, paths };
}

function normBurst(raw, label) {
  ensure(raw && typeof raw === 'object' && !Array.isArray(raw), `${label}：应为对象`);
  ensure(typeof raw.id === 'string' && raw.id, `${label}：id 应为非空字符串`);
  ensure(typeof raw.source === 'string' && raw.source, `${label}：source 应为非空字符串`);
  const span = normSpan(raw.span, label);
  ensure(typeof raw.band === 'string' && raw.band, `${label}：band 应为非空字符串`);
  const burst = { id: raw.id, source: raw.source, span, band: raw.band };
  if (raw.room !== undefined) {
    ensure(typeof raw.room === 'string' && raw.room, `${label}：room 应为非空字符串`);
    burst.room = raw.room;
  }
  return burst;
}

function normObservation(raw, label) {
  let obs = raw;
  if (Array.isArray(raw)) {
    ensure(raw.length === 6, `${label}：应为 [路径, 探头, 起, 止, 频带, [低, 高]]`);
    const [path, mic, s, e, band, level] = raw;
    obs = { path, mic, span: [s, e], band, level };
  }
  ensure(obs && typeof obs === 'object', `${label}：应为数组或对象`);
  ensure(typeof obs.path === 'string' && obs.path, `${label}：路径应为非空字符串`);
  ensure(typeof obs.mic === 'string' && obs.mic, `${label}：探头应为非空字符串`);
  const span = normSpan(obs.span, label);
  ensure(typeof obs.band === 'string' && obs.band, `${label}：频带应为非空字符串`);
  const level = normLevel(obs.level, label);
  return { path: obs.path, mic: obs.mic, span, band: obs.band, level };
}

function normEventObject(raw, label) {
  ensure(raw && typeof raw === 'object' && !Array.isArray(raw), `${label}：应为对象`);
  ensure(EVENT_TYPES.has(raw.type), `${label}：未知事件类型 ${raw.type}`);
  ensure(Number.isFinite(raw.t), `${label}：需要有限时刻 t`);
  if (raw.type === 'ask') {
    ensure(typeof raw.room === 'string' && raw.room, `${label}：ask 需要房间`);
    return { type: 'ask', room: raw.room, t: raw.t };
  }
  if (raw.type === 'trial') {
    ensure(typeof raw.burst === 'string' && raw.burst, `${label}：trial 需要试声 id`);
    return { type: 'trial', burst: raw.burst, t: raw.t };
  }
  ensure(typeof raw.path === 'string' && raw.path, `${label}：${raw.type} 需要路径`);
  return { type: raw.type, path: raw.path, t: raw.t };
}

function normEvent(raw, label) {
  ensure(Array.isArray(raw) && raw.length === 3, `${label}：应为 [类型, 目标, 时刻]`);
  const [type, target, t] = raw;
  if (type === 'ask') return normEventObject({ type, room: target, t }, label);
  if (type === 'trial') return normEventObject({ type, burst: target, t }, label);
  return normEventObject({ type, path: target, t }, label);
}

function normMountWindows(raw, mic) {
  const label = `台架 ${mic}`;
  if (typeof raw === 'string') {
    ensure(raw, `${label}：路径应为非空字符串`);
    return [{ path: raw, span: [-Infinity, Infinity] }];
  }
  ensure(Array.isArray(raw) && raw.length > 0, `${label}：应为路径字符串或窗口数组`);
  const windows = raw.map((w, j) => {
    const wlabel = `${label} 窗口 ${j}`;
    ensure(Array.isArray(w) && w.length === 3, `${wlabel}：应为 [路径, 起, 止|null]`);
    const [path, s, e] = w;
    ensure(typeof path === 'string' && path, `${wlabel}：路径应为非空字符串`);
    ensure(Number.isFinite(s), `${wlabel}：起点应为有限数`);
    ensure(e === null || Number.isFinite(e), `${wlabel}：终点应为有限数或 null（开放）`);
    const end = e === null ? Infinity : e;
    ensure(s < end, `${wlabel}：起点应小于终点`);
    return { path, span: [s, end] };
  }).sort((a, b) => a.span[0] - b.span[0]);
  for (let k = 1; k < windows.length; k += 1) {
    ensure(windows[k - 1].span[1] <= windows[k].span[0], `${label}：适用窗口重叠`);
  }
  return windows;
}

/* ---------------- 建立与校验 ---------------- */

/**
 * 由资料对象建立项目。结构问题（时段、区间、台架、停风窗口、时段容量、
 * 观测与台架不一致等）在此抛出带中文说明的错误；声源是否接入区域属于
 * 接线问题，由 lintProject 提示、在评估时表现为无法归因。
 */
export function createProject(data) {
  ensure(data && typeof data === 'object' && !Array.isArray(data), '项目资料应为对象');
  const owner = new Map();
  const rooms = {};
  ensure(data.rooms && typeof data.rooms === 'object' && !Array.isArray(data.rooms), 'rooms 应为对象');
  for (const [id, room] of Object.entries(data.rooms)) rooms[id] = normRoom(id, room, owner);

  ensure(Array.isArray(data.bursts ?? []), 'bursts 应为数组');
  const bursts = [];
  const burstIds = new Set();
  for (const [i, raw] of (data.bursts ?? []).entries()) {
    const burst = normBurst(raw, `试声 ${raw && raw.id !== undefined ? raw.id : i}`);
    ensure(!burstIds.has(burst.id), `试声 ${burst.id}：id 重复`);
    burstIds.add(burst.id);
    bursts.push(burst);
  }

  const observations = (data.observations ?? []).map((raw, i) => normObservation(raw, `观测 ${i}`));

  ensure(data.background && typeof data.background === 'object' && !Array.isArray(data.background),
    'background 应为对象');
  const background = {};
  for (const [path, level] of Object.entries(data.background)) {
    background[path] = normLevel(level, `背景 ${path}`);
  }

  ensure(data.mounts && typeof data.mounts === 'object' && !Array.isArray(data.mounts), 'mounts 应为对象');
  const mounts = {};
  for (const [mic, raw] of Object.entries(data.mounts)) mounts[mic] = normMountWindows(raw, mic);

  ensure(data.zones && typeof data.zones === 'object' && !Array.isArray(data.zones), 'zones 应为对象');
  const zones = {};
  for (const [room, z] of Object.entries(data.zones)) {
    ensure(rooms[room], `区域 ${room}：房间未登记`);
    ensure(z && Array.isArray(z.feeds) && z.feeds.length > 0, `区域 ${room}：feeds 应为非空数组`);
    const feeds = z.feeds.map(f => {
      ensure(typeof f === 'string' && f, `区域 ${room}：声源应为非空字符串`);
      return f;
    });
    ensure(new Set(feeds).size === feeds.length, `区域 ${room}：声源重复`);
    zones[room] = { feeds };
  }

  ensure(Array.isArray(data.daySlots ?? []), 'daySlots 应为数组');
  const slotIds = new Set();
  const daySlots = (data.daySlots ?? []).map((raw, i) => {
    const label = `白天时段 ${raw && raw.id !== undefined ? raw.id : i}`;
    ensure(raw && typeof raw === 'object', `${label}：应为对象`);
    ensure(typeof raw.id === 'string' && raw.id, `${label}：id 应为非空字符串`);
    ensure(!slotIds.has(raw.id), `白天时段 ${raw.id}：id 重复`);
    slotIds.add(raw.id);
    const span = normSpan(raw.span, label);
    ensure(Number.isInteger(raw.capacity) && raw.capacity >= 0, `${label}：capacity 应为非负整数`);
    return { id: raw.id, span, capacity: raw.capacity };
  }).sort((a, b) => a.span[0] - b.span[0]);
  for (let k = 1; k < daySlots.length; k += 1) {
    ensure(daySlots[k - 1].span[1] <= daySlots[k].span[0], `白天时段 ${daySlots[k].id}：与前者重叠`);
  }

  const events = (data.events ?? []).map((raw, i) => normEvent(raw, `事件 ${i}`));

  const project = {
    rooms,
    pathOwner: owner,
    bursts,
    observations,
    background,
    mounts,
    zones,
    daySlots,
    events,
    control: data.control === undefined ? undefined : structuredClone(data.control),
  };
  validateProject(project);
  return project;
}

/** 探头在某观测窗口内唯一确定的台架路径；探头未登记或窗口内移位时返回 null。 */
export function mountPathFor(project, mic, span) {
  const windows = project.mounts[mic];
  if (!windows) return null;
  const hit = windows.find(w => containsSpan(w.span, span));
  return hit ? hit.path : null;
}

/** 声源经 zones.feeds 可影响的房间列表。 */
export function roomsFedBy(project, source) {
  return Object.keys(project.rooms).filter(id => (project.zones[id]?.feeds ?? []).includes(source));
}

/** 结构校验：观测—台架—背景一致，停风窗口成对，试声预约落在白天时段容量内。 */
export function validateProject(project) {
  for (const [mic, windows] of Object.entries(project.mounts)) {
    for (const w of windows) {
      ensure(project.pathOwner.has(w.path), `台架 ${mic}：路径 ${w.path} 未登记到任何房间`);
    }
  }
  for (const [i, obs] of project.observations.entries()) {
    const label = `观测 ${i}（${obs.path}/${obs.mic}）`;
    ensure(project.pathOwner.has(obs.path), `${label}：路径未登记到任何房间`);
    ensure(project.background[obs.path], `${label}：路径 ${obs.path} 缺少背景底噪`);
    const mounted = mountPathFor(project, obs.mic, obs.span);
    ensure(mounted !== null, `${label}：探头 ${obs.mic} 在该时段没有确定的台架位置`);
    ensure(mounted === obs.path, `${label}：记录路径 ${obs.path} 与当时台架位置 ${mounted} 不一致`);
  }
  validateEvents(project);
}

function validateEvents(project) {
  const damper = new Map(); // path -> 停风起始时刻
  const slotUse = new Map(); // slotId -> 已约数
  for (const [i, ev] of project.events.entries()) {
    const label = `事件 ${i}（${ev.type}）`;
    if (ev.type === 'ask') {
      ensure(project.rooms[ev.room], `${label}：房间 ${ev.room} 未登记`);
      continue;
    }
    if (ev.type === 'trial') {
      const burst = project.bursts.find(b => b.id === ev.burst);
      ensure(burst, `${label}：试声 ${ev.burst} 未登记`);
      const slot = project.daySlots.find(s => coversPoint(s.span, ev.t) && containsSpan(s.span, burst.span));
      ensure(slot, `${label}：试声 ${ev.burst} 在时刻 ${ev.t} 没有可容纳的白天时段`);
      const used = (slotUse.get(slot.id) ?? 0) + 1;
      ensure(used <= slot.capacity, `${label}：白天时段 ${slot.id} 容量已满`);
      slotUse.set(slot.id, used);
      continue;
    }
    ensure(project.pathOwner.has(ev.path), `${label}：路径 ${ev.path} 未登记到任何房间`);
    if (ev.type === 'closeDamper') {
      ensure(!damper.has(ev.path), `${label}：路径 ${ev.path} 已处于停风状态`);
      damper.set(ev.path, ev.t);
    } else if (ev.type === 'reopen') {
      ensure(damper.has(ev.path), `${label}：路径 ${ev.path} 未停风，不能恢复`);
      damper.delete(ev.path);
    }
    // repairActual / repairTicket：登记即可；ticket 未实做不改变任何状态
  }
}

/* ---------------- 事件与状态 ---------------- */

/** 截至 at，各路径的实际停风窗口（closeDamper → reopen，未恢复则到无穷远）。 */
function damperClosedSpans(project, at) {
  const spans = new Map();
  const since = new Map();
  for (const ev of project.events) {
    if (ev.t > at) continue;
    if (ev.type === 'closeDamper') since.set(ev.path, ev.t);
    else if (ev.type === 'reopen' && since.has(ev.path)) {
      const list = spans.get(ev.path) ?? [];
      list.push([since.get(ev.path), ev.t]);
      spans.set(ev.path, list);
      since.delete(ev.path);
    }
  }
  for (const [path, s] of since) {
    const list = spans.get(path) ?? [];
    list.push([s, Infinity]);
    spans.set(path, list);
  }
  return spans;
}

/** 截至 at，各路径的实做补缝时刻（升序）。 */
function repairTimes(project, at) {
  const map = new Map();
  for (const ev of project.events) {
    if (ev.t > at || ev.type !== 'repairActual') continue;
    const list = map.get(ev.path) ?? [];
    list.push(ev.t);
    map.set(ev.path, list);
  }
  for (const list of map.values()) list.sort((a, b) => a - b);
  return map;
}

/** 尚未被实做覆盖的修缝 ticket（ticket 本身不改变结论）。 */
export function pendingTickets(project, roomId, at = Infinity) {
  const room = project.rooms[roomId];
  ensure(room, `房间 ${roomId} 未登记`);
  const done = project.events.filter(e => e.type === 'repairActual' && e.t <= at);
  const pending = [];
  for (const ev of project.events) {
    if (ev.type !== 'repairTicket' || ev.t > at || !room.paths.includes(ev.path)) continue;
    if (!done.some(r => r.path === ev.path && r.t >= ev.t)) pending.push({ path: ev.path, t: ev.t });
  }
  return pending;
}

/* ---------------- 归因 ---------------- */

/**
 * 观测归因：窗口须被某试声完整覆盖，且窗口内只涉及唯一声源（同区域同频带）。
 * 其他房间的脉冲属于别的 feeds 组，不参与竞争。
 */
function attributeObservation(project, roomId, obs) {
  const feeds = project.zones[roomId]?.feeds ?? [];
  const local = project.bursts.filter(b => b.band === obs.band && feeds.includes(b.source));
  const covering = local.filter(b => containsSpan(b.span, obs.span));
  if (!covering.length) return { ok: false, reason: 'no-source', detail: '没有完整覆盖观测窗口的试声' };
  const involved = [...new Set(local.filter(b => overlaps(b.span, obs.span)).map(b => b.source))];
  if (involved.length > 1) {
    return { ok: false, reason: 'contested', rivals: involved, detail: '窗口内存在其他声源，无法归因到本次声源' };
  }
  return { ok: true, bursts: covering.map(b => b.id), sources: involved };
}

function classifyObservation(project, roomId, obs, requirement, closed, repairs) {
  const base = { path: obs.path, mic: obs.mic, band: obs.band, span: obs.span, level: obs.level };
  const closedSpans = closed.get(obs.path) ?? [];
  const fullyClosed = closedSpans.some(sp => containsSpan(sp, obs.span));
  if (!fullyClosed && closedSpans.some(sp => overlaps(sp, obs.span))) {
    return { excluded: { ...base, reason: 'damper-mixed', detail: '观测窗口内通风状态发生变化' } };
  }
  const state = fullyClosed ? 'inspection' : 'delivery';
  const reps = repairs.get(obs.path) ?? [];
  for (const t of reps) {
    if (obs.span[0] < t && t < obs.span[1]) {
      return { excluded: { ...base, reason: 'crosses-repair', detail: `观测窗口跨过时刻 ${t} 的实做补缝` } };
    }
  }
  const latest = reps.length ? reps[reps.length - 1] : null;
  const currency = latest !== null && obs.span[1] <= latest ? 'preRepair' : 'current';
  const attribution = attributeObservation(project, roomId, obs);
  if (!attribution.ok) return { excluded: { ...base, ...attribution } };
  const net = subtractBackground(obs.level, project.background[obs.path]);
  return {
    item: {
      ...base,
      net,
      verdict: judgeLevel(net, requirement),
      state,
      currency,
      bursts: attribution.bursts,
      sources: attribution.sources,
    },
  };
}

function pathStatus(items, excluded) {
  const usable = items.filter(i => i.state === 'delivery' && i.currency === 'current');
  if (usable.some(i => i.verdict === 'violate')) return 'violated';
  if (usable.length > 0 && usable.every(i => i.verdict === 'conform')) return 'conform';
  if (usable.some(i => i.verdict === 'uncertain')) return 'uncertain';
  if (items.some(i => i.state === 'delivery' && i.currency === 'preRepair')) return 'preRepairOnly';
  if (items.some(i => i.state === 'inspection')) return 'inspectionOnly';
  if (excluded.some(e => e.reason === 'contested')) return 'contested';
  if (items.length > 0 || excluded.length > 0) return 'unusable';
  return 'missing';
}

/* ---------------- 评估 ---------------- */

/**
 * 评估房间在时刻 at（默认全部证据）的隔声结论。
 * 某频带可交付 ⇔ 房间登记的每条传声路径都有当前、交付状态、可归因且达标的证据。
 * 返回必须补证的路径、仅检验状态的结果、补缝前保留的证据与被排除的观测。
 */
export function evaluate(project, roomId, at = Infinity) {
  const room = project.rooms[roomId];
  ensure(room, `房间 ${roomId} 未登记`);
  ensure(at === Infinity || Number.isFinite(at), 'at 应为有限数或 Infinity');
  const closed = damperClosedSpans(project, at);
  const repairs = repairTimes(project, at);
  const bands = {};
  const mustSupplement = [];
  const keptPreRepair = [];
  const inspectionOnly = [];
  const excluded = [];
  for (const [band, requirement] of Object.entries(room.bands)) {
    const paths = {};
    const bandMust = [];
    const unexcluded = [];
    for (const path of room.paths) {
      const items = [];
      const ex = [];
      for (const obs of project.observations) {
        if (obs.path !== path || obs.band !== band || obs.span[1] > at) continue;
        const result = classifyObservation(project, roomId, obs, requirement, closed, repairs);
        if (result.excluded) ex.push(result.excluded);
        else items.push(result.item);
      }
      const status = pathStatus(items, ex);
      paths[path] = { status, items, excluded: ex };
      if (status !== 'conform') bandMust.push({ path, status });
      if (status === 'violated') unexcluded.push(path);
      for (const item of items) {
        if (item.currency === 'preRepair') keptPreRepair.push(item);
        else if (item.state === 'inspection') inspectionOnly.push(item);
      }
      excluded.push(...ex);
    }
    bands[band] = {
      requirement,
      deliverable: bandMust.length === 0,
      paths,
      mustSupplement: bandMust,
      unexcluded,
    };
    for (const m of bandMust) mustSupplement.push({ band, path: m.path, status: m.status });
  }
  const deliverableBands = Object.entries(bands).filter(([, b]) => b.deliverable).map(([band]) => band);
  return {
    room: roomId,
    at: at === Infinity ? null : at,
    bands,
    deliverableBands,
    signable: deliverableBands.length === Object.keys(room.bands).length,
    mustSupplement,
    keptPreRepair,
    inspectionOnly,
    excluded,
    pendingTickets: pendingTickets(project, roomId, at),
  };
}

/** 按 ask 事件给出各次住户问询时的结论快照。 */
export function snapshots(project) {
  return project.events
    .filter(ev => ev.type === 'ask')
    .map(ev => ({ room: ev.room, at: ev.t, report: evaluate(project, ev.room, ev.t) }));
}

/* ---------------- 复试组合 ---------------- */

function slotUsage(project, at) {
  const use = new Map();
  for (const ev of project.events) {
    if (ev.type !== 'trial' || ev.t > at) continue;
    const slot = project.daySlots.find(s => coversPoint(s.span, ev.t));
    if (slot) use.set(slot.id, (use.get(slot.id) ?? 0) + 1);
  }
  return use;
}

/** 与某试声同区域同频带且时间相交的其他声源试声。 */
function burstRivals(project, burst) {
  const rooms = roomsFedBy(project, burst.source);
  const feeds = new Set(rooms.flatMap(id => project.zones[id]?.feeds ?? []));
  return project.bursts.filter(b => b.id !== burst.id && b.band === burst.band &&
    b.source !== burst.source && feeds.has(b.source) && overlaps(b.span, burst.span));
}

/** 试声窗口是否被竞争声源完全覆盖（没有任何可归因区间）。 */
export function fullyContested(project, burst) {
  const spans = burstRivals(project, burst).map(b => b.span).sort((a, b) => a[0] - b[0]);
  if (!spans.length) return false;
  let covered = burst.span[0];
  for (const [s, e] of spans) {
    if (s > covered) break;
    if (e > covered) covered = e;
  }
  return covered >= burst.span[1];
}

/**
 * 针对必须补证的（频带, 路径）挑选复试组合：同频带、声源接入该房间、
 * 试声窗口完整落入仍有容量的白天时段。补缝实做后重新调用即可重选组合。
 */
export function planRetests(project, roomId, at = Infinity) {
  const report = evaluate(project, roomId, at);
  const feeds = project.zones[roomId]?.feeds ?? [];
  const usage = slotUsage(project, at);
  return report.mustSupplement.map(need => {
    const options = [];
    for (const burst of project.bursts) {
      if (burst.band !== need.band || !feeds.includes(burst.source)) continue;
      for (const slot of project.daySlots) {
        if (!containsSpan(slot.span, burst.span)) continue;
        const free = slot.capacity - (usage.get(slot.id) ?? 0);
        if (free <= 0) continue;
        options.push({
          burst: burst.id,
          slot: slot.id,
          span: [...burst.span],
          clean: burstRivals(project, burst).length === 0,
        });
      }
    }
    return {
      band: need.band,
      path: need.path,
      status: need.status,
      options,
      note: options.length === 0 ? '没有可容纳的白天时段：需要与住户另约有限的白天窗口' : null,
    };
  });
}

/* ---------------- 自检对照 ---------------- */

/** 出现在观测/台架/背景中但未登记为该房间路径的传声路径。 */
export function unrelatedPaths(project, roomId) {
  const room = project.rooms[roomId];
  ensure(room, `房间 ${roomId} 未登记`);
  const known = new Set(room.paths);
  const seen = new Set();
  for (const obs of project.observations) seen.add(obs.path);
  for (const windows of Object.values(project.mounts)) for (const w of windows) seen.add(w.path);
  for (const path of Object.keys(project.background)) seen.add(path);
  return [...seen].filter(p => !known.has(p)).sort();
}

/** 位置未变、且在路径状态事件（实做补缝/停风/恢复）两侧都有同路径观测的探头。 */
export function stableMounts(project) {
  const result = [];
  for (const [mic] of Object.entries(project.mounts)) {
    const obs = project.observations.filter(o => o.mic === mic).sort((a, b) => a.span[0] - b.span[0]);
    if (obs.length < 2) continue;
    const path = mountPathFor(project, mic, obs[0].span);
    if (!path || !obs.every(o => mountPathFor(project, mic, o.span) === path)) continue;
    const changes = project.events
      .filter(e => e.path === path && ['repairActual', 'closeDamper', 'reopen'].includes(e.type))
      .map(e => e.t);
    if (changes.some(t => obs.some(o => o.span[1] <= t) && obs.some(o => o.span[0] >= t))) {
      result.push(mic);
    }
  }
  return result;
}

function scalar(values) {
  return values.length === 1 ? values[0] : values;
}

/** 派生对照量：与主房间无关的路径、完全没有可归因区间的试声、稳定的台架。 */
export function deriveControl(project) {
  const primary = Object.keys(project.rooms)[0];
  return {
    room: primary,
    unrelated: scalar(unrelatedPaths(project, primary)),
    withoutCompetingBurst: scalar(project.bursts.filter(b => fullyContested(project, b)).map(b => b.id)),
    stableMount: scalar(stableMounts(project)),
  };
}

/** 与资料中的 control 对照；无 control 时只返回派生值。 */
export function checkControl(project) {
  const actual = deriveControl(project);
  if (!project.control) return { actual, expected: null, ok: true, mismatches: [] };
  const keys = ['unrelated', 'withoutCompetingBurst', 'stableMount'];
  const mismatches = keys.filter(k =>
    JSON.stringify(actual[k]) !== JSON.stringify(project.control[k]));
  return { actual, expected: project.control, ok: mismatches.length === 0, mismatches };
}

/* ---------------- 接线提示 ---------------- */

/** 软性问题：声源未接入区域、试声声明的房间与区域不符等。 */
export function lintProject(project) {
  const warnings = [];
  for (const burst of project.bursts) {
    if (roomsFedBy(project, burst.source).length === 0) {
      warnings.push(`试声 ${burst.id}：声源 ${burst.source} 未接入任何区域`);
    }
    if (burst.room !== undefined) {
      if (!project.rooms[burst.room]) warnings.push(`试声 ${burst.id}：房间 ${burst.room} 未登记`);
      else if (!(project.zones[burst.room]?.feeds ?? []).includes(burst.source)) {
        warnings.push(`试声 ${burst.id}：声源 ${burst.source} 未接入区域 ${burst.room}`);
      }
    }
  }
  for (const id of Object.keys(project.rooms)) {
    if (!project.zones[id]) warnings.push(`房间 ${id}：未登记区域声源（zones）`);
  }
  return warnings;
}

/* ---------------- 现场登记（变更） ---------------- */

export function addRoom(project, id, room) {
  ensure(typeof id === 'string' && id, '房间 id 应为非空字符串');
  ensure(!project.rooms[id], `房间 ${id} 已登记`);
  const owner = new Map(project.pathOwner);
  const norm = normRoom(id, room, owner);
  project.rooms[id] = norm;
  project.pathOwner = owner;
  validateProject(project);
  return norm;
}

export function addZone(project, roomId, feeds) {
  ensure(project.rooms[roomId], `房间 ${roomId} 未登记`);
  ensure(!project.zones[roomId], `区域 ${roomId} 已登记`);
  ensure(Array.isArray(feeds) && feeds.length > 0, 'feeds 应为非空数组');
  const list = feeds.map(f => {
    ensure(typeof f === 'string' && f, '声源应为非空字符串');
    return f;
  });
  ensure(new Set(list).size === list.length, '声源重复');
  project.zones[roomId] = { feeds: list };
  return project.zones[roomId];
}

export function addBurst(project, raw) {
  const burst = normBurst(raw, `试声 ${raw && raw.id !== undefined ? raw.id : '(新)'}`);
  ensure(!project.bursts.some(b => b.id === burst.id), `试声 ${burst.id}：id 重复`);
  if (burst.room !== undefined) ensure(project.rooms[burst.room], `试声 ${burst.id}：房间 ${burst.room} 未登记`);
  project.bursts.push(burst);
  validateProject(project);
  return burst;
}

export function addObservation(project, raw) {
  const obs = normObservation(raw, `观测 ${project.observations.length}（新）`);
  project.observations.push(obs);
  try {
    validateProject(project);
  } catch (error) {
    project.observations.pop();
    throw error;
  }
  return obs;
}

export function setBackground(project, path, level) {
  ensure(project.pathOwner.has(path), `路径 ${path} 未登记到任何房间`);
  project.background[path] = normLevel(level, `背景 ${path}`);
  validateProject(project);
  return project.background[path];
}

/** 登记台架：不带窗口表示长期固定；带 [起, 止|null] 则追加一段适用窗口（探头移位）。 */
export function setMount(project, mic, path, window) {
  ensure(typeof mic === 'string' && mic, '探头应为非空字符串');
  ensure(project.pathOwner.has(path), `路径 ${path} 未登记到任何房间`);
  if (window === undefined) {
    project.mounts[mic] = [{ path, span: [-Infinity, Infinity] }];
  } else {
    const [s, e] = window;
    ensure(Number.isFinite(s), '窗口起点应为有限数');
    ensure(e === null || Number.isFinite(e), '窗口终点应为有限数或 null（开放）');
    const end = e === null ? Infinity : e;
    ensure(s < end, '窗口起点应小于终点');
    const windows = [...(project.mounts[mic] ?? []), { path, span: [s, end] }]
      .sort((a, b) => a.span[0] - b.span[0]);
    for (let k = 1; k < windows.length; k += 1) {
      ensure(windows[k - 1].span[1] <= windows[k].span[0], `台架 ${mic}：适用窗口重叠`);
    }
    project.mounts[mic] = windows;
  }
  validateProject(project);
  return project.mounts[mic];
}

export function addSlot(project, raw) {
  ensure(raw && typeof raw === 'object', '白天时段应为对象');
  ensure(typeof raw.id === 'string' && raw.id, '白天时段 id 应为非空字符串');
  ensure(!project.daySlots.some(s => s.id === raw.id), `白天时段 ${raw.id}：id 重复`);
  const span = normSpan(raw.span, `白天时段 ${raw.id}`);
  ensure(Number.isInteger(raw.capacity) && raw.capacity >= 0, `白天时段 ${raw.id}：capacity 应为非负整数`);
  const slot = { id: raw.id, span, capacity: raw.capacity };
  ensure(!project.daySlots.some(s => overlaps(s.span, slot.span)), `白天时段 ${slot.id}：与已有时段重叠`);
  project.daySlots.push(slot);
  project.daySlots.sort((a, b) => a.span[0] - b.span[0]);
  validateProject(project);
  return slot;
}

/** 登记事件：ask / repairTicket / repairActual / closeDamper / reopen / trial。 */
export function appendEvent(project, raw) {
  const ev = normEventObject(raw, `事件 ${project.events.length}（新）`);
  project.events.push(ev);
  try {
    validateEvents(project);
  } catch (error) {
    project.events.pop();
    throw error;
  }
  return ev;
}

/* ---------------- 序列化 ---------------- */

/** 序列化为与输入一致的资料形态（观测与事件回到数组形式）。 */
export function toJSON(project) {
  const out = {
    rooms: Object.fromEntries(Object.entries(project.rooms).map(([id, r]) => [id, {
      bands: { ...r.bands },
      paths: [...r.paths],
    }])),
    bursts: project.bursts.map(b => {
      const o = { id: b.id, source: b.source, span: [...b.span], band: b.band };
      if (b.room !== undefined) o.room = b.room;
      return o;
    }),
    observations: project.observations.map(o => [
      o.path, o.mic, o.span[0], o.span[1], o.band, [o.level[0], o.level[1]],
    ]),
    background: Object.fromEntries(Object.entries(project.background).map(([p, l]) => [p, [...l]])),
    events: project.events.map(ev => {
      if (ev.type === 'ask') return ['ask', ev.room, ev.t];
      if (ev.type === 'trial') return ['trial', ev.burst, ev.t];
      return [ev.type, ev.path, ev.t];
    }),
    daySlots: project.daySlots.map(s => ({ id: s.id, span: [...s.span], capacity: s.capacity })),
    mounts: Object.fromEntries(Object.entries(project.mounts).map(([mic, windows]) => {
      if (windows.length === 1 && windows[0].span[0] === -Infinity && windows[0].span[1] === Infinity) {
        return [mic, windows[0].path];
      }
      return [mic, windows.map(w => [w.path, w.span[0], w.span[1] === Infinity ? null : w.span[1]])];
    })),
    zones: Object.fromEntries(Object.entries(project.zones).map(([r, z]) => [r, { feeds: [...z.feeds] }])),
  };
  if (project.control !== undefined) out.control = structuredClone(project.control);
  return out;
}
