# VRM 标准件（vendored，零 CDN 依赖）

| 模块 | 版本 | 许可 | 用途 |
|---|---|---|---|
| three-0.170.0.module.js | 0.170.0 | MIT | 渲染底座（three-vrm 装载路专用；GLB 裸装载路仍走 ../three.min.js r128） |
| three-vrm-3.7.0.module.js | 3.7.0 | MIT (@pixiv) | VRM 1.0/0.x 解析、人形骨映射、表情、SpringBone、MToon |
| three-vrm-animation-3.7.0.module.js | 3.7.0 | MIT (@pixiv) | VRM 动画（VRMA）+动作混合（备用件，业务层动捕播放器当前直采轨道） |
| GLTFLoader-0.170.0.module.js | 0.170.0 | MIT (three.js examples) | three-vrm 装载路的 GLTF 解析器（VRMLoaderPlugin 挂它） |
| BufferGeometryUtils-0.170.0.module.js | 0.170.0 | MIT (three.js examples) | GLTFLoader 的依赖件 |

来源：npm 官方包（@pixiv/three-vrm 系=VRM 事实标准参考实现；GLTFLoader/BufferGeometryUtils
取自 unpkg three@0.170.0 examples/jsm）。

## 本地化改写
- 模块内裸导入 `from "three"` / `from 'three'` 一律改写为 `from './three-0.170.0.module.js'`
  （相对路径，浏览器 `import()` 免 import map）；GLTFLoader 的
  `from '../utils/BufferGeometryUtils.js'` 改写为 `./BufferGeometryUtils-0.170.0.module.js`。
- 文件名自带版本号=天然缓存键，换版改文件名，不用查询参数。

## 分层边界（2026-12-29 定案）
- 渲染层=three.js（升级不换底座）；资产层=three-vrm（接管 VRM 解析/骨映射/弹簧骨/MToon，
  取代手搓的 J_Bip 正则+morph 索引硬编码）；业务层=自研（动作混合/状态机/表情过渡/
  口型/打断优先级——要跟 Agent 状态咬合）。
- 加载走 ESM `import()`（pet3d.js 动态引入），GLB 款（robot.glb）可走裸 GLTFLoader 回落。

## 接线要点（pet3d.js，2027-01-01）
- `VRMLoaderPlugin(parser, { autoUpdateHumanBones: false })`——**必须关**：
  true（默认）时每次 `VRM.update()` 会把 normalized 静息姿态覆写进 raw 骨，
  业务层角度累加器的姿势每帧被重置回 T-pose。
- 每帧 `vrm.update(dt)`（springBone+lookAt+expressions+MToon 材质时钟）排在
  骨骼合成之后、render 之前。
- VRMLookAt.yaw/pitch 单位=**度**；表情/口型走 `expressionManager.setValue`
  （preset：happy/angry/sad/relaxed/surprised/blink + aa/ih/ou/ee/oh）。

## 升级注意
- three r128→0.170（装载路）：renderer.outputEncoding→outputColorSpace；
  几何/材质 API 有差异，装载路回归必做（GLB/VRM/生成款三路）。
- 升 @pixiv/three-vrm 时同步核对 peer three 版本要求（≥0.137，随包发布节奏推进）。
