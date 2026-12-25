#!/bin/bash
set -eu
cd "$(dirname "$0")/.."
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
cat > "$work/main.swift" <<'SWIFT'
import Foundation
let fm = FileManager.default
let src = URL(fileURLWithPath: "plugin-bridge")
let dir = URL(fileURLWithPath: CommandLine.arguments[1])
let files = BridgeFiles.read(src)
precondition(BridgeFiles.valid(files))
try BridgeFiles.install(files.filter { BridgeFiles.required.contains($0.key) }, to: dir)
for name in BridgeFiles.required {
    for bad in [nil, Data(), Data("<html>error</html>".utf8)] {
        var broken = files
        broken[name] = bad
        do { try BridgeFiles.install(broken, to: dir); fatalError("Accepted invalid " + name) }
        catch { precondition(BridgeFiles.valid(BridgeFiles.read(dir))) }
    }
}
let ui = dir.appendingPathComponent("ui.html")
try fm.removeItem(at: ui)
try fm.createDirectory(at: ui, withIntermediateDirectories: false)
var changed = files
changed["code.js"]!.append(Data("\n// change".utf8))
do { try BridgeFiles.install(changed, to: dir); fatalError("Expected write failure") }
catch { precondition(BridgeFiles.read(dir)["code.js"] == files["code.js"]) }
print("Swift Bridge sync passed")
SWIFT
swiftc macos/Sources/FigCN/BridgeFiles.swift "$work/main.swift" -o "$work/check"
"$work/check" "$work/mac"
swiftc macos/Sources/FigCN/BridgeFiles.swift macos/Tests/BridgeDownload.swift -o "$work/download"
"$work/download"
cp windows/Services/BridgeFiles.cs "$work/"
cat > "$work/check.csproj" <<'XML'
<Project Sdk="Microsoft.NET.Sdk">
<PropertyGroup><TargetFramework>net8.0</TargetFramework><OutputType>Exe</OutputType><ImplicitUsings>enable</ImplicitUsings><Nullable>enable</Nullable></PropertyGroup>
</Project>
XML
cat > "$work/Program.cs" <<'CS'
using FigCN.Services;
var src = args[0];
var dst = args[1];
Directory.CreateDirectory(src);
foreach (var name in new[] {"manifest.json","ui.html","code.js"})
    File.Copy(Path.Combine("plugin-bridge",name),Path.Combine(src,name));
BridgeFiles.Install(src,dst);
foreach (var file in Directory.GetFiles(src)) {
    var bytes = File.ReadAllBytes(file);
    File.Delete(file);
    if (BridgeFiles.IsReady(src)) throw new Exception("Missing file accepted");
    foreach (var text in new[] {"", "<html>error</html>"}) {
        File.WriteAllText(file,text);
        if (BridgeFiles.IsReady(src)) throw new Exception("Bad file accepted");
    }
    File.WriteAllBytes(file,bytes);
}
var ui = Path.Combine(dst,"ui.html");
File.Delete(ui);
Directory.CreateDirectory(ui);
File.AppendAllText(Path.Combine(src,"code.js"),"\n// change");
try { BridgeFiles.Install(src,dst); throw new Exception("Expected write failure"); }
catch (Exception e) when (e is IOException or UnauthorizedAccessException) { }
if (File.ReadAllText(Path.Combine(dst,"code.js")) != File.ReadAllText("plugin-bridge/code.js"))
    throw new Exception("Rollback failed");
Console.WriteLine("C# Bridge sync passed");
CS
dotnet run --project "$work/check.csproj" -- "$work/src" "$work/win"
