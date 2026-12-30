// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "FigCN",
    platforms: [
        .macOS(.v13)
    ],
    products: [
        .executable(name: "FigCN", targets: ["FigCN"]),
        .executable(name: "figcn-proxy-helper", targets: ["figcn-proxy-helper"])
    ],
    targets: [
        .executableTarget(
            name: "FigCN",
            path: "Sources/FigCN",
            resources: [.copy("AISetup.md")],
            linkerSettings: [
                .linkedFramework("SystemConfiguration"),
                .linkedFramework("Security"),
                .linkedFramework("AppKit"),
                .linkedFramework("UserNotifications"),
                .linkedFramework("ServiceManagement")
            ]
        ),
        .executableTarget(
            name: "figcn-proxy-helper",
            path: "Sources/ProxyHelper"
        )
    ]
)
