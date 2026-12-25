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
SWIFT
swiftc Sources/FigCN/{CertAndCacheManager,CertificateFailureMonitor}.swift "$work/main.swift" -o "$work/check"
"$work/check" "$work/other.pem" "$work/main.swift" "$work/missing"
