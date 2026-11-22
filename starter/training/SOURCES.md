# 训练素材来源

- 比赛内核依据项目固定的 `strakam/generals-bots` 2.6.0（提交 `954927f508aa47899019d66317cc313af3e9cc19`），参考 Show1 核心。原引擎版权与 MIT 许可随包保存在 `core/LICENSE-JAX.txt`。
- 固定公开地图来自已验收的 `cricket-arena/topology-rc1`，由 `artifacts/rules-trial-03/map_lab.py` 确定生成；公开三图依次是种子 12010 的 14×14 丘陵、12011 的 18×18 山口和 12012 的 22×22 城群。`maps.json` 保存显式网格、地形、种子、方向和质量检查数据。六类地形权重为 plain 26、hills 22、twin-valley 18、mountain-pass 16、city-cluster 14、massif 4；练习包只公开上述三张练习图，不包含正式 A/B/P/C 图池。
- 同图换位、公开固定陪练及按需回放参考 `Generals-参赛工作区-v1.2` 与 Show1（`6f30e30c83495b11f724ddc4acc5ecdc4f4f9a6b`）。其中的 Locust 蝗虫、Blitz 闪电战、Fortress 铁壁分别提供扩张、进攻、守城风格参考。该包的 MIT 文件适用于上游引擎。本包的陪练从头实现，未分发旧陪练源码。
