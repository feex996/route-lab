# 构建 iPhone 安装包

此目录是 Route Lab iOS 0.1.0 测试版，最低 iOS 17。当前准备基于上游提交 `3f31a1b75f0b157894a785c322e8f19fb0b242cf`，修复了起点坐标文本中对静态格式化函数缺少类型限定的调用，并加入共享 Scheme 与未签名 IPA 构建脚本。

## 使用 Mac 或 GitHub Actions

- Mac：在仓库根目录运行 `bash ios-route-test/scripts/build-unsigned-ipa.sh`，需要 Xcode 和 iPhoneOS SDK。
- GitHub：将准备好的 `ios-phone-install-20261206` 构建分支推到有权限的仓库后，推送会触发 `.github/workflows/ios-unsigned-ipa.yml`。手动触发需要该工作流存在于默认分支。工作流只编译并上传产物，不需要 Apple ID、签名证书或手机 UDID。
- 成功后从对应 Actions run 下载 `RouteLabIOS-unsigned-<提交号>` artifact，里面应有 `RouteLabIOS-0.1.0-unsigned.ipa`、SHA-256 和编译日志。

## 在 Windows 安装到 iPhone

1. 确认 iloader 识别 USB iPhone，手机已解锁并信任电脑。
2. 由用户在 iloader 中登录 Apple ID 并完成验证码。
3. 使用“导入 IPA”载入上一步产物，由 iloader 为该手机签名并安装。
4. 按手机提示信任开发者证书并开启开发者模式；确认应用能打开。免费 Apple ID 签名通常需要每 7 天续签。

## 验证界限

在 Windows 已运行项目现有的 47 项 iOS 静态/路线数学检查、打包脚本语法检查、共享 Scheme XML 与目标引用检查。这些不能代替 Xcode 编译或手机运行。IPA 要在 Mac 环境实际构建成功之后才存在。

应用提供地图规划、本地路线预览、GPX 导入导出和本 App 的 Core Location 读取。GPX 位置回放需要 Xcode 调试会话；单独侧载此 App 不会修改其他 App 的定位。
