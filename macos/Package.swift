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
        .target(name: "ProxyPolicy"),
        .testTarget(name: "ProxyPolicyTests", dependencies: ["ProxyPolicy"]),
        .executableTarget(
            name: "FigCN",
            dependencies: ["ProxyPolicy"],
            path: "Sources/FigCN",
            resources: [.copy("AISetup.md"), .copy("Doubao.md")],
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
            dependencies: ["ProxyPolicy"],
            path: "Sources/ProxyHelper"
        )
    ]
)
