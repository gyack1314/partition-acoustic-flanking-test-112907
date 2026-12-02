# 墙体隔声实测的旁路归因与补缝交接

每条观测已按设备单位存为线性能量区间，单位为抽象刻度。试声 burst 记录发声窗口和频带，按半开窗口解释。closeDamper 与 reopen 是实际通风口状态。door 与 plenum 为可能传声路径。修缝 ticket 尚未接受时不会发生变化。 zones.feeds 声明哪些源可能影响同一房间，独立组可同时记录。台架位置及实际停风必须有适用窗口；从总量扣掉背景时仍保留区间不确定性。

资料目录 inputs 包含 case.json。资料入口只检查文件和 JSON 外层格式。

## 项目组成

- `inspect-inputs.mjs`：资料入口，只检查文件与 JSON 外层格式。
- `src/intervals.mjs`：半开时段与线性能量区间运算（扣背景保留区间不确定性）。
- `src/project.mjs`：归因与结论引擎——登记、校验、评估、复试组合、自检对照。
- `field.mjs`：现场端，登记新房间、试声、实做及恢复，查询可交付频带与必须补证的传声路径。

## 结论规则

- 观测按真实发声时段、频带、台架位置与背景底噪辨认：窗口须被某试声完整覆盖，
  且窗口内只涉及唯一声源（同区域同频带）才归因；总声级相同也要按频带区分试次。
- 其他房间同一刻的脉冲属于别的 feeds 组，互不影响；窗口内有竞争声源时不下结论。
- 净能量区间跨承诺值时为 uncertain；超过承诺值的路径即旁路不能排除的范围。
- 探头移位后，旧观测只作它当时那条传声路径的证据。
- 临时封堵（closeDamper）期间的好结果仅属检验状态；恢复通风（reopen）后才能判断交付承诺。
- repairActual 是按路径局部的实做补缝：该路径此前证据保留但标记为补缝前；
  repairTicket 未实做时不改变任何结论。
- 某频带可交付 ⇔ 房间登记的每条传声路径都有当前、交付状态、可归因且达标的证据；
  不能凭单个测点下降签整道隔墙。
- 复试组合从必须补证项出发：同频带、本区声源、试声窗口完整落入仍有容量的白天时段；
  补缝实做后重新调用 planRetests 即可重选组合。

## 本地运行

使用 Node.js 22 和 npm 安装锁定环境、检查资料并运行测试。

```sh
npm ci --ignore-scripts --no-audit --no-fund
node inspect-inputs.mjs
npm test
```

可向检查入口传入另一个资料目录。输出包含相对文件名及字节数，错误会附上文件名。

## 现场端

```sh
node field.mjs inputs/case.json report home   # 可交付频带与必须补证的传声路径
node field.mjs inputs/case.json snapshot      # 各次住户问询时的结论
node field.mjs inputs/case.json plan home     # 复试组合建议（试声 × 白天时段）
node field.mjs inputs/case.json control       # 自检对照
```

登记类命令写回项目文件：

```sh
node field.mjs p.json init
node field.mjs p.json add-room home low=4,high=4 door,plenum
node field.mjs p.json add-zone home A
node field.mjs p.json set-background door 0 1
node field.mjs p.json mount m1 door
node field.mjs p.json add-burst b1 A 0 5 low
node field.mjs p.json observe door m1 1 2 low 2 3
node field.mjs p.json add-slot d1 8 12 1
node field.mjs p.json trial b1 8
node field.mjs p.json repair door 6        # 实做补缝
node field.mjs p.json close-damper plenum 8
node field.mjs p.json reopen plenum 10     # 恢复通风
node field.mjs p.json ask home 13
node field.mjs p.json report home
```
