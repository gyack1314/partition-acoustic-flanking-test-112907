#!/usr/bin/env node
/**
 * 现场端：在项目文件上登记新房间、试声、实做及恢复，
 * 并查询可交付的频带与必须补证的传声路径。
 *
 * 用法：node field.mjs <项目文件> <命令> [参数]
 *
 * 查询：
 *   report [房间] [--at T]        可交付频带与必须补证的传声路径（缺省全部房间）
 *   snapshot                      按 ask 事件给出各次住户问询时的结论
 *   plan <房间>                   针对必须补证项给出复试组合（试声 × 白天时段）
 *   control                       自检对照（unrelated / withoutCompetingBurst / stableMount）
 *   lint                          接线提示（声源未接入区域等）
 *
 * 登记（写回项目文件）：
 *   init
 *   add-room <id> <bands> <paths>       bands 形如 low=4,high=4；paths 逗号分隔
 *   add-zone <房间> <声源,声源,...>
 *   add-burst <id> <声源> <起> <止> <频带> [房间]
 *   set-background <路径> <低> <高>
 *   mount <探头> <路径> [起] [止]       不带起止表示长期固定；带起止追加适用窗口
 *   observe <路径> <探头> <起> <止> <频带> <低> <高>
 *   add-slot <id> <起> <止> <容量>
 *   ticket <路径> <时刻>                修缝 ticket（未实做，不改变结论）
 *   repair <路径> <时刻>                实做补缝
 *   close-damper <路径> <时刻>          临时封堵（其间结果仅属检验状态）
 *   reopen <路径> <时刻>                恢复（恢复通风后才能判断交付承诺）
 *   trial <试声> <时刻>                 在白天时段内预约试声
 *   ask <房间> <时刻>                   登记住户问询
 */
import { readFile, writeFile } from 'node:fs/promises';
import { basename, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  addBurst,
  addObservation,
  addRoom,
  addSlot,
  addZone,
  appendEvent,
  checkControl,
  createProject,
  evaluate,
  lintProject,
  planRetests,
  setBackground,
  setMount,
  snapshots,
  toJSON,
} from './src/project.mjs';

function num(value, label) {
  const n = Number(value);
  if (!Number.isFinite(n)) throw new Error(`${label}：应为数值，得到 ${value}`);
  return n;
}

function parseBands(text) {
  const bands = {};
  for (const part of String(text).split(',')) {
    const [band, value] = part.split('=');
    if (!band || value === undefined || value === '') {
      throw new Error('频带承诺形如 low=4,high=4');
    }
    bands[band] = num(value, `频带 ${band}`);
  }
  return bands;
}

function parseList(text) {
  const list = String(text).split(',').map(s => s.trim()).filter(Boolean);
  if (!list.length) throw new Error('需要至少一项（逗号分隔）');
  return list;
}

async function load(file) {
  return createProject(JSON.parse(await readFile(file, 'utf8')));
}

async function save(file, project) {
  await writeFile(file, JSON.stringify(toJSON(project), null, 2) + '\n');
}

function need(args, count, usage) {
  if (args.length < count) throw new Error(`参数不足：${usage}`);
}

async function main(argv) {
  const [file, command, ...args] = argv;
  if (!file || !command) throw new Error('用法：node ' + basename(process.argv[1] ?? 'field.mjs') + ' <项目文件> <命令> [参数]');

  if (command === 'init') {
    const project = createProject({
      rooms: {}, bursts: [], observations: [], background: {},
      events: [], daySlots: [], mounts: {}, zones: {},
    });
    await save(file, project);
    return { ok: true, command, file };
  }

  const project = await load(file);

  switch (command) {
    case 'report': {
      const rest = [...args];
      let at = Infinity;
      const atIndex = rest.indexOf('--at');
      if (atIndex !== -1) {
        if (atIndex + 1 >= rest.length) throw new Error('--at 需要数值');
        at = num(rest[atIndex + 1], '--at');
        rest.splice(atIndex, 2);
      }
      if (rest.length > 1) throw new Error('report 至多一个房间参数');
      if (rest[0]) return evaluate(project, rest[0], at);
      return Object.fromEntries(Object.keys(project.rooms).map(id => [id, evaluate(project, id, at)]));
    }
    case 'snapshot':
      return snapshots(project);
    case 'plan': {
      need(args, 1, 'plan <房间>');
      return planRetests(project, args[0]);
    }
    case 'control':
      return checkControl(project);
    case 'lint':
      return { warnings: lintProject(project) };
    case 'add-room': {
      need(args, 3, 'add-room <id> <bands> <paths>');
      addRoom(project, args[0], { bands: parseBands(args[1]), paths: parseList(args[2]) });
      break;
    }
    case 'add-zone': {
      need(args, 2, 'add-zone <房间> <声源,...>');
      addZone(project, args[0], parseList(args[1]));
      break;
    }
    case 'add-burst': {
      need(args, 5, 'add-burst <id> <声源> <起> <止> <频带> [房间]');
      const [id, source, s, e, band, room] = args;
      addBurst(project, { id, source, span: [num(s, '起'), num(e, '止')], band, ...(room ? { room } : {}) });
      break;
    }
    case 'set-background': {
      need(args, 3, 'set-background <路径> <低> <高>');
      setBackground(project, args[0], [num(args[1], '低'), num(args[2], '高')]);
      break;
    }
    case 'mount': {
      need(args, 2, 'mount <探头> <路径> [起] [止]');
      const [mic, path, s, e] = args;
      if (s === undefined) setMount(project, mic, path);
      else setMount(project, mic, path, [num(s, '起'), e === undefined ? null : num(e, '止')]);
      break;
    }
    case 'observe': {
      need(args, 7, 'observe <路径> <探头> <起> <止> <频带> <低> <高>');
      const [path, mic, s, e, band, lo, hi] = args;
      addObservation(project, [path, mic, num(s, '起'), num(e, '止'), band, [num(lo, '低'), num(hi, '高')]]);
      break;
    }
    case 'add-slot': {
      need(args, 4, 'add-slot <id> <起> <止> <容量>');
      addSlot(project, { id: args[0], span: [num(args[1], '起'), num(args[2], '止')], capacity: num(args[3], '容量') });
      break;
    }
    case 'ticket':
    case 'repair':
    case 'close-damper':
    case 'reopen':
    case 'ask':
    case 'trial': {
      need(args, 2, `${command} <目标> <时刻>`);
      const t = num(args[1], '时刻');
      if (command === 'ticket') appendEvent(project, { type: 'repairTicket', path: args[0], t });
      else if (command === 'repair') appendEvent(project, { type: 'repairActual', path: args[0], t });
      else if (command === 'close-damper') appendEvent(project, { type: 'closeDamper', path: args[0], t });
      else if (command === 'reopen') appendEvent(project, { type: 'reopen', path: args[0], t });
      else if (command === 'ask') appendEvent(project, { type: 'ask', room: args[0], t });
      else appendEvent(project, { type: 'trial', burst: args[0], t });
      break;
    }
    default:
      throw new Error(`未知命令 ${command}`);
  }

  await save(file, project);
  return { ok: true, command, file };
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    const result = await main(process.argv.slice(2));
    if (result !== undefined) console.log(JSON.stringify(result, null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

export { main };
