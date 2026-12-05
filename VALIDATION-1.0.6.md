# 轨迹模拟器 1.0.6 验证记录

验证对象：`dev.dsh.routelab`，versionName `1.0.6`、versionCode `7`、minSdk `26`、targetSdk `35`。验证日期：2026-12-05（Asia/Shanghai）。

## 自动测试

- `node --check app/assets/app.js`：通过。
- `node tests/ui-test.cjs`：**317 项**界面／桥接断言通过，包括偏移滑块默认值、0/2/5 米地图几何、重复点与超长路线保护、闭合接缝切线连续性、版本化 GPX 有效轨迹往返和二次偏移防止。
- `python3 tests/run-service-test.py`：**546 项**服务生命周期断言通过。
- `RouteEngineTest`：**1,124 项**通过，覆盖闭环接缝圆滑、圆角路线、发夹弯采样、起终点保持、偏移幅度与距离、JSON 配置和范围校验。
- `PaceProfileTest`：**11,589 项**通过。
- `FixedPositionTest`：**43 项**通过。
- 合计 **13,619 项**断言通过。

界面测试使用 DOM／地图桩，不是 WebView 截图或视觉验收；服务测试使用 JVM Android 替身，不会调用真机 `LocationManager`。

## APK 构建与签名

- `python3 build.py`：Android API 35 Java 编译、D8 打包完成。
- `apksigner verify --verbose`：APK v2、v3 签名通过；`zipalign -c 4`：通过。
- APK 元数据：包名 `dev.dsh.routelab`，versionName `1.0.6`，versionCode `7`，minSdk `26`，targetSdk `35`。
- 签名证书 SHA-256：`b8ecef58d132f63cc002375b111d5b2bc2f7228c1cc6e4cae5a79c4fc363fdbd`，与 1.0.5 相同。
- APK 大小：123,835 字节。
- APK SHA-256：`003a1e6d74778db6008c7ac5b98b59f0c86ed00e20ee390d0aff74d57a1bb03d`。

## 尚待真机验证

未在 Android 手机上安装 1.0.6 或实测地图圆角效果、后台定位输出及回读回调。系统模拟位置标记仍保留；第三方应用可能采用、忽略或拒绝模拟位置，自动测试不代表其接受结果。
