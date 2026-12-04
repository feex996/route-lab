# 1.0.4 验证记录

验证对象：轨迹模拟器 1.0.4，包名 `dev.dsh.routelab`，versionCode 5，最低 Android API 26，目标 API 35。验证日期：2026-12-05（Asia/Shanghai）。应用身份以本地源码与 APK 为准，未联网比对。

## 自动回归

- `node --check app/assets/app.js`：通过。
- `node tests/ui-test.cjs`：**261 项**界面／桥接断言通过。包括原有路线、真实位置、地图、配速和定点回归，以及新增虚拟起点、首点锚定、蓝点分离、草稿恢复、定点转路线状态、失败／取消、延迟参数和浏览器倒计时暂停恢复。
- `python3 tests/run-service-test.py`：**546 项**服务生命周期断言通过。包括 5／6 秒倒计时、等待期间零速和固定起点输出、倒计时暂停／恢复及精确边界、延迟和暂停时间排除、停止清理、固定位置到路线交接资源复用、坏计划保留原定点服务。
- `RouteEngineTest`：**1,090 项**路线与计划断言通过，包含起跑延迟默认值、边界、JSON 往返和非法输入。
- `PaceProfileTest`：**11,589 项**配速曲线断言通过。
- `FixedPositionTest`：**43 项**坐标模型断言通过。
- 共 **13,529 项**界面、服务、路线、配速和坐标断言通过。

界面测试使用 LinkeDOM／Leaflet 桩与可控时钟；服务测试以确定性 JVM Android 替身运行实际服务源码，不调用 Android Binder／真实 LocationManager，也不操作手机定位。它们不等同于 Android 设备或 WebView 视觉测试。

## 构建与 APK 核验

- `python3 build.py`：API 35 Java 编译、D8、构建完成。
- `apksigner verify --verbose`：签名通过，v2、v3 有效；`zipalign -c 4`：通过。
- aapt 元数据：`dev.dsh.routelab`，versionName `1.0.4`、versionCode `5`、minSdk `26`、targetSdk `35`。
- 与工作区保留的 1.0.3 APK 对比，签名证书 SHA-256 一致：`b8ecef58d132f63cc002375b111d5b2bc2f7228c1cc6e4cae5a79c4fc363fdbd`。
- APK 大小：107451 字节。
- APK SHA-256：`24ed3a1545c9ea3183e7aa8b1054efb05c5db8a5d7a7ff1ecbcad39a87fb901c`。
- APK ZIP 完整性通过；其中 `index.html`、`app.js`、`app.css` 与源码逐字节一致；DEX 含 `startDelaySeconds` 与 `countdownSeconds` 字段。

## 尚未验证

未在目标 Android 手机上安装本版或实测定位输出；未做 WebView 窄屏视觉检查。Android 真机上的权限弹窗、厂商前后台限制、定位源实际交接和其他 App 是否读取／采用模拟坐标，仍待设备验证。系统模拟定位标记保留，App 不改写真 GPS 测量值或其他传感器值，也不保证第三方只读取模拟来源。

## 重跑测试

设置 `JSON_JAR` 指向含 `org.json` 的 JAR；默认工具环境位于上级 `.android-port-tools/json-20240303.jar`。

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
