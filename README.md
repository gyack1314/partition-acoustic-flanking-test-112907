# 墙体隔声实测的旁路归因与补缝交接

每条观测已按设备单位存为线性能量区间，单位为抽象刻度。试声 burst 记录发声窗口和频带，按半开窗口解释。closeDamper 与 reopen 是实际通风口状态。door 与 plenum 为可能传声路径。修缝 ticket 尚未接受时不会发生变化。 zones.feeds 声明哪些源可能影响同一房间，独立组可同时记录。台架位置及实际停风必须有适用窗口；从总量扣掉背景时仍保留区间不确定性。

资料目录 inputs 包含 case.json。资料入口只检查文件和 JSON 外层格式。

## 本地运行

使用 Node.js 22 和 npm 安装锁定环境、检查资料并运行测试。

```sh
npm ci --ignore-scripts --no-audit --no-fund
node inspect-inputs.mjs
npm test
```

可向检查入口传入另一个资料目录。输出包含相对文件名及字节数，错误会附上文件名。
