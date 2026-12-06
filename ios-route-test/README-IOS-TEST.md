# 轨迹模拟器 iOS 测试版（Route Lab iOS Test）

把 Android「轨迹模拟器」的路线规划核心移植成可以在 **Mac + Xcode** 中打开的 SwiftUI 测试项目。它用于**开发你自己的 iOS App / 调试自有位置代码**：在地图上选虚拟起点、画路线、设配速／圈数／起跑延迟，导出带时间轴的 GPX，然后让 Xcode 按这条 GPX 回放位置来驱动你自己的测试代码。

**能力边界（重要）**

- 本项目**不修改 iPhone 的系统定位**，也不能向其他 App 注入位置。普通 iOS App 没有 Android「模拟位置信息应用」那样的全局测试定位能力。
- GPX 回放只作用于 **Xcode 调试会话／测试计划**下运行的 App（自有 App 或模拟器）。
- 系统会把这类位置标记为软件模拟；自有代码可用 `CLLocation.sourceInformation?.isSimulatedBySoftware` 识别（见 Apple 文档）。
- 本项目不是越狱／容器／代理方案，不针对或修改第三方 App 的定位读取。

## 项目结构

```
ios-route-test/
  RouteLabIOS.xcodeproj/     Xcode 工程（iOS 17，SwiftUI，自动签名）
  RouteLabIOS/
    ContentView.swift        全部界面与算法：地图选点、参数、GPX 解析/生成、定位测试面板
    Info.plist               包信息、GPX 文件类型声明、定位用途说明
  Samples/
    SampleRoute.gpx          示例路线（首点静止 6 秒后开始移动）
```

## 在 Xcode 中使用

1. 把 `ios-route-test` 目录拷到 Mac，双击打开 `RouteLabIOS.xcodeproj`。
2. 在 Signing & Capabilities 里选择你的团队（个人 Apple ID 免费签名即可，模拟器不需要签名）。
3. 选 iPhone 模拟器或已配对的真机，运行。
4. 界面操作与 Android 版一致：
   - 点地图设置虚拟起点，或直接输入纬度／经度；
   - 「以此起点重画路线」会清掉旧路线并从所选坐标开始；
   - 继续点地图添加途经点；设置平均配速（2:00–30:00/公里）、圈数（1–100，开放路线只能一圈）、起跑延迟（0–300 秒，默认 6 秒）、平滑配速波动（0–20%）；
   - 「开始本地路线预览」只在 App 内做地图动画，验证路线形状和倒计时。
5. 「导出 Xcode GPX」保存路线。GPX 内含 `<time>` 时间轴：起跑延迟期间位置保持起点静止，之后按目标平均配速推进，全程平均配速保持目标值。

## 让 Xcode 回放这条路线（驱动你自己的 App）

按 Apple 官方说明（"Simulating location in tests"）：

- 跑测试时：Xcode 菜单 `Product > Test Plan > Edit Test Plan > Configuration`，在 Localization 下点 `Simulated Location`，选 `Add GPX File to Workspace`，加入导出的 GPX。
- 运行调试时：在调试栏的位置按钮（Debug > Simulate Location）里选择已加入工作区的 GPX。
- 你自己的 App 用 `CLLocationManager` 收到的位置就会按 GPX 时间轴变化；示例工程的「Xcode / 本 App 定位测试」面板会显示坐标和 `isSimulatedBySoftware` 标记，可直接用来核对回放是否生效。

## 验证状态（本环境限制）

开发环境是 Android 上的 Ubuntu（无 macOS／Xcode／swiftc），因此**本仓库没有编译过 Swift、没有生成或签名任何 IPA**。已在本环境完成：

- `Info.plist` 用 plist 解析器校验；
- 示例与导出格式对应的 GPX 通过 XML 解析校验；
- `project.pbxproj` 的结构检查（括号配平、对象 ID 唯一、引用文件存在）；
- Swift 源码的静态结构检查（括号配平、字符串外无残留语法符号）；
- 用 Python 复刻 `timedTrack` 核心算法做数值验证：起点静止时间、距离单调推进、总用时与目标配速一致、平均配速误差小于 1%。

真机编译、运行、GPX 回放表现需要在 Mac/Xcode 上按上面步骤自行验证。坐标为 WGS84；GPX 上限 5000 点、2 MB，路线单圈 20 米–200 公里。
