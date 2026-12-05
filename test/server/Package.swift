// swift-tools-version: 6.2
import PackageDescription

// A server for the integration tests and the example dashboard.
// Uses the local checkouts next to this repository, to test against the current Swift code.
let package = Package(
    name: "soil-test-server",
    platforms: [.macOS(.v13)],
    dependencies: [
        .package(url: "https://github.com/DLR-RB/soil-core-swift.git", branch: "main"),
        .package(path: "../../../soil-websocket-swift"),
        .package(path: "../../../soil-security-swift"),
        .package(url: "https://github.com/apple/swift-nio-ssl.git", from: "2.29.0"),
    ],
    targets: [
        .executableTarget(
            name: "SoilTestServer",
            dependencies: [
                .product(name: "Soil", package: "soil-core-swift"),
                .product(name: "soil-websocket-swift", package: "soil-websocket-swift"),
                .product(name: "SoilAuthentication", package: "soil-security-swift"),
                .product(name: "NIOSSL", package: "swift-nio-ssl"),
            ]
        ),
    ]
)
