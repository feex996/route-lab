import SwiftUI
import MapKit
import CoreLocation
import UniformTypeIdentifiers
import Foundation
import Combine

final class LocationProbe: NSObject, ObservableObject, CLLocationManagerDelegate {
    @Published private(set) var location: CLLocation?
    @Published private(set) var status = "未启动定位读取"
    private let manager = CLLocationManager()

    override init() {
        super.init()
        manager.delegate = self
        manager.desiredAccuracy = kCLLocationAccuracyBest
    }
    func start() {
        switch manager.authorizationStatus {
        case .notDetermined:
            status = "等待定位权限"
            manager.requestWhenInUseAuthorization()
        case .authorizedAlways, .authorizedWhenInUse:
            status = "正在读取本测试 App 的 Core Location"
            manager.startUpdatingLocation()
        case .denied, .restricted:
            status = "定位权限已拒绝；请在系统设置中为本测试 App 打开定位"
        @unknown default:
            status = "当前系统定位权限状态未知"
        }
    }
    func stop() {
        manager.stopUpdatingLocation()
        status = "已停止读取定位"
    }
    func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
        if manager.authorizationStatus == .authorizedAlways || manager.authorizationStatus == .authorizedWhenInUse {
            status = "正在读取本测试 App 的 Core Location"
            manager.startUpdatingLocation()
        }
    }
    func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        guard let latest = locations.last else { return }
        location = latest
        status = "Core Location 已更新"
    }
    func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {
        status = "Core Location：\(error.localizedDescription)"
    }
}

@main
struct RouteLabIOSApp: App {
    var body: some Scene {
        WindowGroup { ContentView() }
    }
}

struct RoutePoint: Identifiable, Equatable {
    let id = UUID()
    var latitude: Double
    var longitude: Double
    var coordinate: CLLocationCoordinate2D { CLLocationCoordinate2D(latitude: latitude, longitude: longitude) }

    init(_ coordinate: CLLocationCoordinate2D) {
        latitude = coordinate.latitude
        longitude = coordinate.longitude
    }
    init(latitude: Double, longitude: Double) {
        self.latitude = latitude
        self.longitude = longitude
    }
}

struct TimedPoint {
    var point: RoutePoint
    var timestamp: Date
}

struct GPXDocument: FileDocument {
    static var readableContentTypes: [UTType] { [.gpx] }
    var text: String

    init(text: String = "") { self.text = text }
    init(configuration: ReadConfiguration) throws {
        guard let data = configuration.file.regularFileContents,
              let value = String(data: data, encoding: .utf8) else {
            throw CocoaError(.fileReadCorruptFile)
        }
        text = value
    }
    func fileWrapper(configuration: WriteConfiguration) throws -> FileWrapper {
        FileWrapper(regularFileWithContents: Data(text.utf8))
    }
}

extension UTType {
    static var gpx: UTType { UTType(exportedAs: "com.example.RouteLab.gpx", conformingTo: .xml) }
}

struct ContentView: View {
    @StateObject private var locationProbe = LocationProbe()
    @State private var camera: MapCameraPosition = .region(
        MKCoordinateRegion(center: CLLocationCoordinate2D(latitude: 37.7749, longitude: -122.4194),
                           span: MKCoordinateSpan(latitudeDelta: 0.012, longitudeDelta: 0.012)))
    @State private var startPoint: RoutePoint?
    @State private var route: [RoutePoint] = []
    @State private var choosingStart = false
    @State private var paceSecondsPerKm = 360
    @State private var laps = 1
    @State private var closed = false
    @State private var delaySeconds = 6
    @State private var variationPercent = 8
    @State private var previewTrack: [TimedPoint] = []
    @State private var previewStart: Date?
    @State private var previewNow = Date()
    @State private var pauseStarted: Date?
    @State private var pausedTotal: TimeInterval = 0
    @State private var isPaused = false
    @State private var showExporter = false
    @State private var showImporter = false
    @State private var exportDocument = GPXDocument()
    @State private var message = "先在地图上点选虚拟起点，再添加路线点。"
    @State private var errorMessage: String?

    private var validRoute: Bool {
        guard route.count >= 2 && (closed || laps == 1) else { return false }
        let oneLap = RouteMath.length(route, closed: closed, laps: 1)
        return oneLap >= 20 && oneLap <= 200_000
    }
    private var effectivePreviewTime: Date? {
        guard let begin = previewStart else { return nil }
        let reference = pauseStarted ?? previewNow
        let elapsed = max(0, reference.timeIntervalSince(begin) - pausedTotal)
        return begin.addingTimeInterval(elapsed)
    }
    private var currentPreviewPoint: RoutePoint? {
        guard let currentTime = effectivePreviewTime, !previewTrack.isEmpty else { return nil }
        if currentTime <= previewTrack[0].timestamp { return previewTrack[0].point }
        if let last = previewTrack.last, currentTime >= last.timestamp { return last.point }
        var low = 0, high = previewTrack.count - 1
        while low + 1 < high {
            let middle = (low + high) / 2
            if previewTrack[middle].timestamp < currentTime { low = middle } else { high = middle }
        }
        let a = previewTrack[low], b = previewTrack[high]
        let span = b.timestamp.timeIntervalSince(a.timestamp)
        let fraction = span > 0 ? min(1, max(0, currentTime.timeIntervalSince(a.timestamp) / span)) : 1
        return RouteMath.interpolate(a.point, b.point, fraction)
    }
    private var previewRemaining: Int {
        guard let begin = previewStart, let currentTime = effectivePreviewTime else { return delaySeconds }
        let elapsed = currentTime.timeIntervalSince(begin)
        return max(0, Int(ceil(Double(delaySeconds) - elapsed)))
    }
    private var previewRunning: Bool {
        guard let currentTime = effectivePreviewTime, let end = previewTrack.last?.timestamp else { return false }
        return isPaused || currentTime < end
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(spacing: 16) {
                    Text("仅供自有 iOS App／Xcode 调试：此工具不修改 iPhone 的系统定位，也不向其他 App 注入位置。")
                        .font(.footnote).foregroundStyle(.orange).frame(maxWidth: .infinity, alignment: .leading)
                        .padding(12).background(.orange.opacity(0.10), in: RoundedRectangle(cornerRadius: 12))

                    mapPanel
                    locationPanel
                    startPanel
                    settingsPanel
                    previewPanel
                    gpxPanel
                    Text(message).font(.footnote).foregroundStyle(.secondary).frame(maxWidth: .infinity, alignment: .leading)
                }
                .padding()
            }
            .navigationTitle("路线测试工具")
            .navigationBarTitleDisplayMode(.inline)
            .fileImporter(isPresented: $showImporter, allowedContentTypes: [.gpx, .xml]) { result in
                importGPX(result)
            }
            .fileExporter(isPresented: $showExporter, document: exportDocument, contentType: .gpx,
                          defaultFilename: "RouteLab-iOS-Test") { result in
                switch result {
                case .success(let url): message = "GPX 已保存：\(url.lastPathComponent)；将它加入 Xcode 的 Scheme Location 用于调试自有 App。"
                case .failure(let error): errorMessage = error.localizedDescription
                }
            }
            .alert("操作未完成", isPresented: Binding(get: { errorMessage != nil }, set: { if !$0 { errorMessage = nil } })) {
                Button("好", role: .cancel) { errorMessage = nil }
            } message: { Text(errorMessage ?? "") }
            .task(id: previewStart != nil && !isPaused) {
                guard previewStart != nil else { return }
                while !Task.isCancelled {
                    previewNow = Date()
                    if !isPaused, let currentTime = effectivePreviewTime,
                       currentTime >= (previewTrack.last?.timestamp ?? .distantPast) {
                        previewStart = nil
                        message = "本地路线预览完成；未调用系统定位 API。"
                        break
                    }
                    try? await Task.sleep(nanoseconds: 250_000_000)
                }
            }
        }
    }

    private var mapPanel: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text("路线地图").font(.headline)
                Spacer()
                Text(choosingStart ? "点地图设置起点" : "点地图添加路线点")
                    .font(.caption).foregroundStyle(.secondary)
            }
            MapReader { proxy in
                Map(position: $camera, interactionModes: .all) {
                    if route.count > 1 {
                        MapPolyline(coordinates: route.map(\.coordinate)).stroke(.teal, lineWidth: 5)
                    }
                    if let startPoint {
                        Annotation("虚拟起点", coordinate: startPoint.coordinate, anchor: .bottom) {
                            Text("起").font(.caption.bold()).foregroundStyle(.white)
                                .padding(8).background(.orange, in: Circle()).overlay(Circle().stroke(.white, lineWidth: 2))
                        }
                    }
                    ForEach(Array(route.enumerated()), id: \.offset) { index, point in
                        if index > 0 {
                            Annotation("\(index + 1)", coordinate: point.coordinate) {
                                Text("\(index + 1)").font(.caption.bold()).foregroundStyle(.teal)
                                    .padding(7).background(.white, in: Circle()).overlay(Circle().stroke(.teal, lineWidth: 2))
                            }
                        }
                    }
                    if let currentPreviewPoint {
                        Annotation("本地预览", coordinate: currentPreviewPoint.coordinate) {
                            Circle().fill(.blue).frame(width: 18, height: 18).overlay(Circle().stroke(.white, lineWidth: 3))
                                .shadow(color: .black.opacity(0.25), radius: 3)
                        }
                    }
                }
                .mapStyle(.standard(elevation: .flat))
                .frame(height: 330)
                .clipShape(RoundedRectangle(cornerRadius: 16))
                .onTapGesture { screenPoint in
                    guard let coordinate = proxy.convert(screenPoint, from: .local) else { return }
                    addMapPoint(coordinate)
                }
            }
            HStack {
                Button("选起点") { choosingStart = true; message = "点地图或输入经纬度设置新的虚拟起点。" }
                Spacer()
                Button("回到起点") { centerOnStart() }.disabled(startPoint == nil)
                Button("撤销") { undoPoint() }.disabled(route.isEmpty || previewRunning)
                Button("清空") { clearRoute() }.disabled(previewRunning)
            }
            .buttonStyle(.bordered)
        }
        .padding(12).background(.background, in: RoundedRectangle(cornerRadius: 18)).overlay {
            RoundedRectangle(cornerRadius: 18).stroke(.quaternary, lineWidth: 1)
        }
    }

    private var locationPanel: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text("Xcode / 本 App 定位测试").font(.headline)
                Spacer()
                Button("读取本 App 位置") { locationProbe.start() }.buttonStyle(.borderedProminent)
                    .accessibilityIdentifier("startLocationProbe")
                Button("停止") { locationProbe.stop() }.buttonStyle(.bordered)
            }
            Text(locationProbe.status).font(.caption).foregroundStyle(.secondary)
            if let location = locationProbe.location {
                Text(ContentView.fixed("Core Location：%.6f, %.6f · 精度 ±%.0f 米",
                            location.coordinate.latitude, location.coordinate.longitude, location.horizontalAccuracy))
                    .font(.system(.caption, design: .monospaced))
                    .accessibilityIdentifier("locationProbeCoordinate")
                let softwareSimulated = location.sourceInformation?.isSimulatedBySoftware == true
                Text(softwareSimulated
                     ? "来源标记：系统报告为软件模拟位置（例如 Xcode GPX）"
                     : "来源标记：未标记为软件模拟；这不单独证明来自硬件 GPS")
                    .font(.caption2).foregroundStyle(softwareSimulated ? .orange : .secondary)
            } else {
                Text("授权后仅显示此测试 App 自己收到的 Core Location。用 Xcode Test Plan 的 GPX 回放验证。")
                    .font(.caption2).foregroundStyle(.secondary)
            }
        }
        .padding(12).background(.background, in: RoundedRectangle(cornerRadius: 18)).overlay {
            RoundedRectangle(cornerRadius: 18).stroke(.quaternary, lineWidth: 1)
        }
    }

    private var startPanel: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("虚拟起点 · WGS84").font(.headline)
            HStack(spacing: 8) {
                TextField("纬度", text: $latitudeText).keyboardType(.decimalPad).textFieldStyle(.roundedBorder)
                TextField("经度", text: $longitudeText).keyboardType(.decimalPad).textFieldStyle(.roundedBorder)
                Button("设置") { setStartFromFields() }.buttonStyle(.borderedProminent).disabled(previewRunning)
            }
            if let startPoint {
                Text(fixed("%.6f, %.6f", startPoint.latitude, startPoint.longitude))
                    .font(.system(.caption, design: .monospaced)).foregroundStyle(.secondary)
                Button("以此起点重画路线（清除旧路线）") {
                    route = [startPoint]; choosingStart = false; message = "新路线已从虚拟起点开始，继续点地图添加途经点。"
                    camera = .region(MKCoordinateRegion(center: startPoint.coordinate, span: MKCoordinateSpan(latitudeDelta: 0.008, longitudeDelta: 0.008)))
                }.buttonStyle(.bordered).disabled(previewRunning)
            } else {
                Text("尚未选择起点。地图点选后，路线第一个点会固定为所选坐标。")
                    .font(.caption).foregroundStyle(.secondary)
            }
        }
        .padding(12).background(.background, in: RoundedRectangle(cornerRadius: 18)).overlay {
            RoundedRectangle(cornerRadius: 18).stroke(.quaternary, lineWidth: 1)
        }
    }
    @State private var latitudeText = ""
    @State private var longitudeText = ""

    private var settingsPanel: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("跑步参数").font(.headline)
            Stepper(value: $paceSecondsPerKm, in: 120...1800, step: 15) {
                HStack { Text("平均配速"); Spacer(); Text(paceString(paceSecondsPerKm) + " / 公里").monospacedDigit() }
            }.disabled(previewRunning)
            Stepper(value: $laps, in: 1...100) {
                HStack { Text("圈数"); Spacer(); Text("\(laps)") }
            }.disabled(previewRunning || !closed)
            Toggle("闭合路线", isOn: $closed).disabled(previewRunning)
                .onChange(of: closed) { _, isClosed in
                    if !isClosed { laps = 1 }
                }
            Stepper(value: $delaySeconds, in: 0...300) {
                HStack { Text("起跑延迟"); Spacer(); Text(delaySeconds == 0 ? "立即" : "\(delaySeconds) 秒") }
            }.disabled(previewRunning)
            Stepper(value: $variationPercent, in: 0...20, step: 2) {
                HStack { Text("平滑配速波动"); Spacer(); Text("±\(variationPercent)%") }
            }.disabled(previewRunning)
            HStack {
                Text("路线点：\(route.count)")
                Spacer()
                Text(ContentView.fixed("单圈 %.2f km", RouteMath.length(route, closed: closed, laps: 1) / 1000))
            }.font(.caption).foregroundStyle(.secondary)
            Text("倒计时会在 GPX 时间轴上让起点保持静止；导入 Xcode 后由 Xcode 调试会话驱动自有测试 App。")
                .font(.caption2).foregroundStyle(.secondary)
        }
        .padding(12).background(.background, in: RoundedRectangle(cornerRadius: 18)).overlay {
            RoundedRectangle(cornerRadius: 18).stroke(.quaternary, lineWidth: 1)
        }
    }

    private var previewPanel: some View {
        VStack(spacing: 10) {
            if previewRunning, let currentPreviewPoint {
                Text(previewRemaining > 0 ? "起跑倒计时：\(previewRemaining) 秒 · 本地预览" : "路线预览中 · 本地动画")
                    .font(.headline).foregroundStyle(.teal)
                Text(ContentView.fixed("当前预览坐标 %.6f, %.6f", currentPreviewPoint.latitude, currentPreviewPoint.longitude))
                    .font(.caption.monospaced()).foregroundStyle(.secondary)
                HStack {
                    Button(isPaused ? "继续预览" : "暂停预览") { togglePause() }.buttonStyle(.bordered)
                    Button("停止预览") { stopPreview() }.buttonStyle(.borderedProminent).tint(.red)
                }
            } else {
                Button("开始本地路线预览") { beginPreview() }
                    .buttonStyle(.borderedProminent).disabled(!validRoute)
                Text("本地预览只动画地图标记，不提供系统级定位。")
                    .font(.caption).foregroundStyle(.secondary)
            }
            if !validRoute {
                Text(route.count < 2 ? "先选择虚拟起点并添加至少一个后续路线点。" : "路线须为 20 米至 200 公里，开放路线只能跑一圈。")
                    .font(.caption).foregroundStyle(.orange)
            }
        }
        .frame(maxWidth: .infinity).padding(12).background(.background, in: RoundedRectangle(cornerRadius: 18))
    }

    private var gpxPanel: some View {
        HStack {
            Button("导入 GPX") { showImporter = true }.buttonStyle(.bordered)
            Spacer()
            Button("导出 Xcode GPX") { prepareExport() }.buttonStyle(.borderedProminent).disabled(!validRoute || previewRunning)
        }
    }

    private func addMapPoint(_ coordinate: CLLocationCoordinate2D) {
        guard !previewRunning else { return }
        guard abs(coordinate.latitude) <= 85 else { errorMessage = "纬度需在 −85 到 85 之间。"; return }
        let point = RoutePoint(coordinate)
        if choosingStart || startPoint == nil {
            startPoint = point; route = [point]; choosingStart = false
            latitudeText = ContentView.fixed("%.6f", point.latitude); longitudeText = ContentView.fixed("%.6f", point.longitude)
            message = "虚拟起点已设置。继续点地图添加后续路线点。"
        } else if route.count < 5000 {
            route.append(point); message = "已添加路线点 \(route.count)。"
        } else { errorMessage = "路线最多支持 5000 个点。" }
    }

    private func setStartFromFields() {
        guard let latitude = Double(latitudeText.trimmingCharacters(in: .whitespaces)),
              let longitude = Double(longitudeText.trimmingCharacters(in: .whitespaces)),
              latitude.isFinite, longitude.isFinite, abs(latitude) <= 85, abs(longitude) <= 180 else {
            errorMessage = "请输入有效 WGS84 坐标：纬度 −85…85，经度 −180…180。"; return
        }
        let point = RoutePoint(latitude: latitude, longitude: longitude)
        startPoint = point; route = [point]; choosingStart = false
        camera = .region(MKCoordinateRegion(center: point.coordinate, span: MKCoordinateSpan(latitudeDelta: 0.008, longitudeDelta: 0.008)))
        message = "起点已设置，新路线从该坐标开始。继续点地图添加途经点。"
    }

    private func centerOnStart() {
        guard let point = startPoint else { return }
        camera = .region(MKCoordinateRegion(center: point.coordinate, span: MKCoordinateSpan(latitudeDelta: 0.008, longitudeDelta: 0.008)))
    }
    private func undoPoint() {
        guard !previewRunning, !route.isEmpty else { return }
        route.removeLast()
        if route.isEmpty { startPoint = nil }
        else { startPoint = route[0] }
    }
    private func clearRoute() {
        route.removeAll(); startPoint = nil; choosingStart = true; message = "路线已清空，请重新选择虚拟起点。"
    }

    private func beginPreview() {
        guard validRoute else { return }
        do {
            let track = try RouteMath.timedTrack(points: route, closed: closed, laps: laps,
                                                paceSecondsPerKm: paceSecondsPerKm,
                                                delaySeconds: delaySeconds,
                                                variationPercent: variationPercent,
                                                startDate: Date())
            previewTrack = track
            previewStart = track.first?.timestamp
            pausedTotal = 0; pauseStarted = nil; isPaused = false; previewNow = Date()
            message = "本地预览已开始。未请求定位权限，也未更改设备或其他 App 的定位。"
        } catch { errorMessage = error.localizedDescription }
    }
    private func togglePause() {
        if isPaused {
            if let pauseStarted { pausedTotal += Date().timeIntervalSince(pauseStarted) }
            self.pauseStarted = nil; isPaused = false
        } else {
            pauseStarted = Date(); isPaused = true
        }
        previewNow = Date()
    }
    private func stopPreview() {
        previewStart = nil; previewTrack.removeAll(); pauseStarted = nil; pausedTotal = 0; isPaused = false
        message = "本地预览已停止。"
    }
    private func prepareExport() {
        guard validRoute else { errorMessage = "请先完成至少 20 米的有效路线。"; return }
        do {
            let track = try RouteMath.timedTrack(points: route, closed: closed, laps: laps,
                                                paceSecondsPerKm: paceSecondsPerKm,
                                                delaySeconds: delaySeconds,
                                                variationPercent: variationPercent,
                                                startDate: Date())
            exportDocument = GPXDocument(text: GPXWriter.make(track))
            showExporter = true
            message = "GPX 已生成，选择保存位置后可加入 Xcode Scheme 的模拟位置设置。"
        } catch { errorMessage = error.localizedDescription }
    }
    private func importGPX(_ result: Result<URL, Error>) {
        do {
            let url = try result.get()
            let scoped = url.startAccessingSecurityScopedResource()
            defer { if scoped { url.stopAccessingSecurityScopedResource() } }
            let data = try Data(contentsOf: url)
            guard data.count <= 2_000_000 else { throw RouteError.fileTooLarge }
            let parser = GPXParser()
            let xml = XMLParser(data: data); xml.delegate = parser
            guard xml.parse(), parser.points.count >= 2 else { throw RouteError.invalidGPX }
            let loaded = RouteMath.downsample(parser.points, maximum: 5000)
            route = loaded; startPoint = loaded.first; choosingStart = false
            latitudeText = ContentView.fixed("%.6f", loaded[0].latitude)
            longitudeText = ContentView.fixed("%.6f", loaded[0].longitude)
            centerOnStart(); message = "已导入 GPX（\(loaded.count) 个路线点）。"
        } catch { errorMessage = error.localizedDescription }
    }

    private func paceString(_ value: Int) -> String { "\(value / 60):\(String(format: "%02d", value % 60))" }

    /// Fixed POSIX decimal point so coordinates stay machine-readable in any device locale.
    nonisolated static func fixed(_ format: String, _ arguments: CVarArg...) -> String {
        String(format: format, locale: Locale(identifier: "en_US_POSIX"), arguments: arguments)
    }
}

enum RouteError: LocalizedError {
    case invalidGPX, fileTooLarge, invalidRoute
    var errorDescription: String? {
        switch self {
        case .invalidGPX: return "GPX 无效或路线点不足。"
        case .fileTooLarge: return "GPX 文件需小于 2 MB。"
        case .invalidRoute: return "路线参数无效。"
        }
    }
}

final class GPXParser: NSObject, XMLParserDelegate {
    private(set) var points: [RoutePoint] = []
    func parser(_ parser: XMLParser, didStartElement elementName: String, namespaceURI: String?, qualifiedName qName: String?, attributes attributeDict: [String: String] = [:]) {
        guard ["trkpt", "rtept", "wpt"].contains(elementName), points.count < 50_000,
              let latText = attributeDict["lat"], let lonText = attributeDict["lon"],
              let lat = Double(latText), let lon = Double(lonText), lat.isFinite, lon.isFinite,
              abs(lat) <= 85, abs(lon) <= 180 else { return }
        points.append(RoutePoint(latitude: lat, longitude: lon))
    }
}

enum RouteMath {
    static let earthRadius = 6_371_008.8

    static func distance(_ a: RoutePoint, _ b: RoutePoint) -> Double {
        let rad = Double.pi / 180
        let dLat = (b.latitude - a.latitude) * rad
        let dLon = wrappedLongitudeDelta(a.longitude, b.longitude) * rad
        let h = pow(sin(dLat / 2), 2) + cos(a.latitude * rad) * cos(b.latitude * rad) * pow(sin(dLon / 2), 2)
        return 2 * earthRadius * atan2(sqrt(min(1, h)), sqrt(max(0, 1 - h)))
    }
    static func length(_ points: [RoutePoint], closed: Bool, laps: Int) -> Double {
        let expanded = path(points, closed: closed, laps: laps)
        guard expanded.count > 1 else { return 0 }
        return zip(expanded, expanded.dropFirst()).reduce(0.0) { $0 + distance($1.0, $1.1) }
    }
    static func path(_ points: [RoutePoint], closed: Bool, laps: Int) -> [RoutePoint] {
        guard points.count > 1 else { return points }
        var oneLap = points
        if closed && distance(oneLap[0], oneLap[oneLap.count - 1]) > 0.1 { oneLap.append(oneLap[0]) }
        var result = [oneLap[0]]
        for _ in 0..<max(1, laps) { result.append(contentsOf: oneLap.dropFirst()) }
        return result
    }
    static func wrappedLongitudeDelta(_ a: Double, _ b: Double) -> Double {
        var delta = (b - a).truncatingRemainder(dividingBy: 360)
        if delta > 180 { delta -= 360 }
        if delta < -180 { delta += 360 }
        return delta
    }
    static func interpolate(_ a: RoutePoint, _ b: RoutePoint, _ fraction: Double) -> RoutePoint {
        let f = min(1, max(0, fraction))
        var longitude = a.longitude + wrappedLongitudeDelta(a.longitude, b.longitude) * f
        longitude = (longitude + 540).truncatingRemainder(dividingBy: 360) - 180
        return RoutePoint(latitude: a.latitude + (b.latitude - a.latitude) * f, longitude: longitude)
    }
    static func downsample(_ points: [RoutePoint], maximum: Int) -> [RoutePoint] {
        guard points.count > maximum, maximum > 2 else { return points }
        return (0..<maximum).map { index in points[index * (points.count - 1) / (maximum - 1)] }
    }

    static func timedTrack(points: [RoutePoint], closed: Bool, laps: Int, paceSecondsPerKm: Int,
                           delaySeconds: Int, variationPercent: Int, startDate: Date) throws -> [TimedPoint] {
        guard points.count >= 2, (120...1800).contains(paceSecondsPerKm), (1...100).contains(laps),
              (0...300).contains(delaySeconds), (0...20).contains(variationPercent), (closed || laps == 1) else {
            throw RouteError.invalidRoute
        }
        let coordinates = path(points, closed: closed, laps: laps)
        guard coordinates.count >= 2 else { throw RouteError.invalidRoute }
        var cumulative = [0.0]
        for index in 1..<coordinates.count {
            cumulative.append(cumulative[index - 1] + distance(coordinates[index - 1], coordinates[index]))
        }
        let totalDistance = cumulative.last ?? 0
        guard totalDistance >= 20, totalDistance <= 20_000_000 else { throw RouteError.invalidRoute }
        let movingDuration = totalDistance * Double(paceSecondsPerKm) / 1000
        let grid = 4096
        let amplitude = Double(variationPercent) / 100
        let cycles = max(1, Int((movingDuration / 90).rounded()))
        var normalizedTimes = Array(repeating: 0.0, count: grid + 1)
        for index in 1...grid {
            let x0 = Double(index - 1) / Double(grid)
            let x1 = Double(index) / Double(grid)
            let middle = (x0 + x1) / 2
            let paceRatio = 1 + amplitude * sin(2 * Double.pi * Double(cycles) * middle)
            normalizedTimes[index] = normalizedTimes[index - 1] + paceRatio * (x1 - x0)
        }
        let rawTotal = normalizedTimes[grid]
        for index in 0...grid { normalizedTimes[index] = normalizedTimes[index] / rawTotal * movingDuration }
        let count = max(1, min(12_000, Int(ceil(movingDuration))))
        var result = [TimedPoint(point: coordinates[0], timestamp: startDate)]
        if delaySeconds > 0 {
            result.append(TimedPoint(point: coordinates[0], timestamp: startDate.addingTimeInterval(Double(delaySeconds))))
        }
        for sample in 1...count {
            let elapsed = movingDuration * Double(sample) / Double(count)
            let fraction = fractionAtTime(elapsed, times: normalizedTimes)
            let point = coordinate(at: totalDistance * fraction, points: coordinates, cumulative: cumulative)
            result.append(TimedPoint(point: point, timestamp: startDate.addingTimeInterval(Double(delaySeconds) + elapsed)))
        }
        return result
    }
    private static func fractionAtTime(_ seconds: Double, times: [Double]) -> Double {
        if seconds <= 0 { return 0 }
        if seconds >= times[times.count - 1] { return 1 }
        var low = 0, high = times.count - 1
        while low + 1 < high {
            let middle = (low + high) / 2
            if times[middle] < seconds { low = middle } else { high = middle }
        }
        let span = times[high] - times[low]
        let local = span > 0 ? (seconds - times[low]) / span : 1
        return (Double(low) + local) / Double(times.count - 1)
    }
    private static func coordinate(at distanceAlong: Double, points: [RoutePoint], cumulative: [Double]) -> RoutePoint {
        guard let last = points.last else { return RoutePoint(latitude: 0, longitude: 0) }
        if distanceAlong >= cumulative.last ?? 0 { return last }
        var low = 0, high = cumulative.count - 1
        while low + 1 < high {
            let middle = (low + high) / 2
            if cumulative[middle] < distanceAlong { low = middle } else { high = middle }
        }
        let span = cumulative[high] - cumulative[low]
        let fraction = span > 0 ? (distanceAlong - cumulative[low]) / span : 0
        return interpolate(points[low], points[high], fraction)
    }
}

enum GPXWriter {
    static func make(_ points: [TimedPoint]) -> String {
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.timeZone = TimeZone(identifier: "UTC")
        formatter.dateFormat = "yyyy-MM-dd'T'HH:mm:ss'Z'"
        let body = points.map { point in
            ContentView.fixed("    <trkpt lat=\"%.8f\" lon=\"%.8f\"><time>%@</time></trkpt>",
                              point.point.latitude, point.point.longitude, formatter.string(from: point.timestamp))
        }.joined(separator: "\n")
        return """
        <?xml version="1.0" encoding="UTF-8"?>
        <gpx version="1.1" creator="RouteLab iOS Test" xmlns="http://www.topografix.com/GPX/1/1">
          <metadata><name>RouteLab iOS Xcode Test Route</name></metadata>
          <trk><name>Simulated running route</name><trkseg>
        \(body)
          </trkseg></trk>
        </gpx>
        """
    }
}
