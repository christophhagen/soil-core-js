// swift-tools-version: 6.2
import PackageDescription

// A server for the integration tests and the example dashboard.
// To test against local checkouts of the Swift packages, replace a dependency with e.g. `.package(path: "../../../soil-websocket-swift")`.
let package = Package(
    name: "soil-test-server",
    platforms: [.macOS(.v13)],
    dependencies: [
        .package(url: "https://github.com/DLR-RB/soil-core-swift.git", from: "1.0.0"),
        .package(url: "https://github.com/christophhagen/soil-websocket-swift.git", from: "1.0.1"),
        .package(url: "https://github.com/christophhagen/soil-security-swift.git", branch: "main"),  // No releases yet
        .package(url: "https://github.com/apple/swift-nio-ssl.git", from: "2.29.0"),
        .package(url: "https://github.com/apple/swift-crypto.git", "3.0.0"..<"6.0.0"),
    ],
    targets: [
        .executableTarget(
            name: "SoilTestServer",
            dependencies: [
                .product(name: "Soil", package: "soil-core-swift"),
                .product(name: "SoilWebsocket", package: "soil-websocket-swift"),
                .product(name: "SoilAuthentication", package: "soil-security-swift"),
                .product(name: "SoilSecurity", package: "soil-security-swift"),
                .product(name: "NIOSSL", package: "swift-nio-ssl"),
                .product(name: "Crypto", package: "swift-crypto"),
            ]
        ),
    ]
)
