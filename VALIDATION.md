# 轨迹模拟器 1.0.5 验证记录

验证对象：轨迹模拟器 1.0.5，包名 `dev.dsh.routelab`，versionCode 6，最低 Android API 26，目标 API 35。验证日期：2026-12-05（Asia/Shanghai）。应用身份以本地源码与 APK 为准，未联网比对。

## 自动回归

- `node --check app/assets/app.js`：通过。
- `node tests/ui-test.cjs`：**270 项**界面／桥接断言通过。原有路线、虚拟起点、起跑延迟、倒计时与定点回归全部保留；新增回读面板检查：仅模拟运行时可启动、桥接调用、提供者与系统 mock 标记显示、坐标展示、不覆盖真实蓝点、活动时禁止重复订阅、显式停止、模拟结束自动锁定。
- `python3 tests/run-service-test.py`：**546 项**服务生命周期断言通过。
- `RouteEngineTest`：**1,090 项**；`PaceProfileTest`：**11,589 项**；`FixedPositionTest`：**43 项**。
- 共 **13,538 项**断言通过。

界面测试使用 LinkeDOM／Leaflet 桩；服务测试以 JVM Android 替身运行实际服务源码，不调用 Android Binder／真实 LocationManager，也不操作手机定位。回读面板的系统回调行为（真实 GPS／网络投递、mock 标记实际取值）只能在 Android 设备上验证。

## 新增回读诊断

- 仅当本 App 模拟服务运行时才允许开始回读；通过精确位置权限后订阅 Android `LocationManager` 的 GPS／网络回调，只读显示坐标、提供者、精度、速度和系统 mock 标记（API 31+ 用 `isMock()`，低版本用 `isFromMockProvider()`）。
- 停止模拟、页面销毁或用户点击停止都会撤销监听；权限缺失或无可用提供者会停止并提示。回读不写任何位置，也不修改真实定位蓝点。
- 能力边界：回读结果只反映本机 LocationManager 测试提供者；不代表第三方 App 的定位读取方式或接受结果。系统模拟标记保留，App 不隐藏真实定位，也不保证任何第三方优先采用模拟坐标。

## 构建与 APK 核验

- `python3 build.py`：API 35 Java 编译（含 MainActivity 回读代码）、D8、构建完成。
- `apksigner verify --verbose`：v2、v3 签名通过；`zipalign -c 4`：通过。
- aapt 元数据：`dev.dsh.routelab`，versionName `1.0.5`、versionCode `6`、minSdk `26`、targetSdk `35`。
- 与 1.0.3／1.0.4 发布包签名证书一致：`b8ecef58d132f63cc002375b111d5b2bc2f7228c1cc6e4cae5a79c4fc363fdbd`。
- APK 大小：111547 字节。
- APK SHA-256：`f12a2aba4266f0a044885d3c0c7f81c490fac403564569b99b94946a1710a470`。
- APK ZIP 完整性通过；`index.html`、`app.js`、`app.css` 与源码逐字节一致；DEX 含回读桥接类。

## 尚未验证

未在目标 Android 手机上安装本版或实测定位输出与回读回调；未做 WebView 窄屏视觉检查。真机权限弹窗、厂商后台限制、回读回调实际送达、其他 App 是否读取／采用模拟坐标，仍待设备验证。App 不隐藏真实定位，也不承诺第三方接受模拟位置。

## 重跑测试

设置 `JSON_JAR` 指向含 `org.json` 的 JAR；默认位于上级 `.android-port-tools/json-20240303.jar`。

```sh
node --check app/assets/app.js
node tests/ui-test.cjs
mkdir -p tests/classes
javac --release 8 -encoding UTF-8 \
  -classpath "$JSON_JAR" \
  -d tests/classes \
  app/src/dev/dsh/routelab/RouteEngine.java \
  app/src/dev/dsh/routelab/AppPlan.java \
  app/src/dev/dsh/routelab/PaceProfile.java \
  app/src/dev/dsh/routelab/FixedPosition.java \
  tests/RouteEngineTest.java \
  tests/PaceProfileTest.java \
  tests/FixedPositionTest.java
java -cp "tests/classes:$JSON_JAR" dev.dsh.routelab.RouteEngineTest
java -cp "tests/classes:$JSON_JAR" dev.dsh.routelab.PaceProfileTest
java -cp "tests/classes:$JSON_JAR" dev.dsh.routelab.FixedPositionTest
python3 tests/run-service-test.py
python3 build.py
```
