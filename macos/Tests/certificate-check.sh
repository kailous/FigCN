#!/bin/bash
# Read-only trust checks. No keychain changes.
set -eu
cd "$(dirname "$0")/.."
work=$(mktemp -d)
trap 'rm -f "$work/other.pem" "$work/main.swift" "$work/check"; rmdir "$work"' EXIT
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj '/O=FigCN/CN=FigCN Local CA' \
    -keyout /dev/null -out "$work/other.pem" 2>/dev/null
cat > "$work/main.swift" <<'SWIFT'
import Foundation
for path in CommandLine.arguments.dropFirst() {
    precondition(!CertManager.isTrustedRoot(at: URL(fileURLWithPath: path)))
}
let line = "[FigCN] MITM 处理失败 (www.figma.com): received fatal alert: CertificateUnknown"
var monitor = CertificateFailureMonitor()
precondition(monitor.record(line, now: 0) == .log)
precondition(monitor.record(line, now: 12) == .log)
precondition(monitor.record(line, now: 13) == .log)
precondition(monitor.record(line, now: 14) == .warn)
precondition(monitor.record(line, now: 15) == .suppress)
precondition(monitor.record("unrelated", now: 16) == .log)
precondition(monitor.record(line, now: 74) == .summary(2))
print("Certificate rejection and log aggregation checks passed")
let fm = FileManager.default
let fixture = fm.temporaryDirectory.appendingPathComponent(UUID().uuidString).resolvingSymlinksInPath()
let root = fixture.appendingPathComponent("Figma")
let cache = root.appendingPathComponent("DesktopProfile/one/Cache")
try fm.createDirectory(at: cache, withIntermediateDirectories: true)
defer { try? fm.removeItem(at: fixture) }
let document = root.appendingPathComponent("saved.fig")
try Data("fixture".utf8).write(to: document)
precondition(!FigmaCacheManager.hasCache(in: root))
try Data("fixture".utf8).write(to: cache.appendingPathComponent("old"))
try fm.createSymbolicLink(at: root.appendingPathComponent("Code Cache"), withDestinationURL: fixture)
precondition(FigmaCacheManager.hasCache(in: root))
precondition(FigmaCacheManager.clearCache(in: root).clearedCount == 1)
precondition(!FigmaCacheManager.hasCache(in: root) && fm.fileExists(atPath: document.path))
print("Isolated desktop cache and symlink checks passed")
SWIFT
swiftc Sources/FigCN/{CertAndCacheManager,CertificateFailureMonitor}.swift "$work/main.swift" -o "$work/check"
"$work/check" "$work/other.pem" "$work/main.swift" "$work/missing"
