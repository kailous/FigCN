#!/usr/bin/env swift
import Foundation
import CoreImage
import Vision
import AppKit

/// FigCN 微信群二维码生成器（圆形码眼 + 圆润点阵 + 居中微信绿标）
/// 用法：
///   swift scripts/generate-wechat-qr.swift <微信群截图路径 或 https://weixin.qq.com/g/...> [输出SVG路径]

let args = CommandLine.arguments
guard args.count >= 2 else {
    fputs("Usage: swift scripts/generate-wechat-qr.swift <qr-image-or-url> [output.svg]\n", stderr)
    exit(1)
}

let input = args[1]
let outputPath = args.count >= 3 ? args[2] : "docs/wechat-group-qr.svg"

let qrMessage: String
if input.hasPrefix("http://") || input.hasPrefix("https://") {
    qrMessage = input
} else {
    guard let nsImg = NSImage(contentsOfFile: input),
          let tiff = nsImg.tiffRepresentation,
          let rep = NSBitmapImageRep(data: tiff),
          let srcCg = rep.cgImage else {
        fputs("Error: 无法读取图片 \(input)\n", stderr)
        exit(1)
    }
    let req = VNDetectBarcodesRequest()
    req.symbologies = [.qr]
    let handler = VNImageRequestHandler(cgImage: srcCg, options: [:])
    try handler.perform([req])
    guard let obs = req.results?.first, let decoded = obs.payloadStringValue else {
        fputs("Error: 未在图片中识别到二维码\n", stderr)
        exit(1)
    }
    qrMessage = decoded
    print("[FigCN QR] 已解析原二维码内容: \(qrMessage)")
}

let ctx = CIContext(options: [.useSoftwareRenderer: true])
guard let filter = CIFilter(name: "CIQRCodeGenerator") else {
    fputs("Error: CIQRCodeGenerator 不可用\n", stderr)
    exit(1)
}
filter.setValue(qrMessage.data(using: .utf8), forKey: "inputMessage")
filter.setValue("H", forKey: "inputCorrectionLevel") // H 级 30% 容错，支持居中微信图标

guard let outImg = filter.outputImage,
      let cgImg = ctx.createCGImage(outImg, from: outImg.extent) else {
    fputs("Error: 生成二维码矩阵失败\n", stderr)
    exit(1)
}

let w = Int(outImg.extent.width)
let h = Int(outImg.extent.height)
var pixels = [UInt8](repeating: 0, count: w * h * 4)
let colorSpace = CGColorSpaceCreateDeviceRGB()
guard let bmpCtx = CGContext(
    data: &pixels,
    width: w,
    height: h,
    bitsPerComponent: 8,
    bytesPerRow: w * 4,
    space: colorSpace,
    bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
) else {
    fputs("Error: 创建位图上下文失败\n", stderr)
    exit(1)
}
bmpCtx.draw(cgImg, in: CGRect(x: 0, y: 0, width: w, height: h))

var grid = Array(repeating: Array(repeating: false, count: w), count: h)
for y in 0..<h {
    for x in 0..<w {
        let idx = (y * w + x) * 4
        grid[y][x] = pixels[idx] < 128
    }
}

var minX = w, minY = h, maxX = 0, maxY = 0
for y in 0..<h {
    for x in 0..<w {
        if grid[y][x] {
            if x < minX { minX = x }
            if y < minY { minY = y }
            if x > maxX { maxX = x }
            if y > maxY { maxY = y }
        }
    }
}
let n = max(maxX - minX + 1, maxY - minY + 1)

func isFinder(_ r: Int, _ c: Int) -> Bool {
    if r < 7 && c < 7 { return true }
    if r < 7 && c >= n - 7 { return true }
    if r >= n - 7 && c < 7 { return true }
    return false
}

let quiet = 3
let total = n + quiet * 2
let cell: Double = 10.0
let size = Double(total) * cell

// 居中微信图标挖空区域（边长占比 ~20%，远低于 H 级 30% 纠错上限，保证秒扫）
let centerStart = Double(n) * 0.40
let centerEnd = Double(n) * 0.60

var svg = """
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 \(Int(size)) \(Int(size))" width="\(Int(size))" height="\(Int(size))" shape-rendering="geometricPrecision">
  <rect width="100%" height="100%" rx="28" fill="#FFFFFF"/>
  <g fill="#111318">

"""

// 圆形码眼（严格保持 7:5:3 = 1:1:3:1:1 标准扫码比例）
func addCircularFinder(_ fr: Int, _ fc: Int) {
    let cx = (Double(fc + quiet) + 3.5) * cell
    let cy = (Double(fr + quiet) + 3.5) * cell
    svg += "    <circle cx=\"\(String(format: "%.1f", cx))\" cy=\"\(String(format: "%.1f", cy))\" r=\"\(String(format: "%.1f", 3.5 * cell))\" fill=\"#111318\"/>\n"
    svg += "    <circle cx=\"\(String(format: "%.1f", cx))\" cy=\"\(String(format: "%.1f", cy))\" r=\"\(String(format: "%.1f", 2.5 * cell))\" fill=\"#FFFFFF\"/>\n"
    svg += "    <circle cx=\"\(String(format: "%.1f", cx))\" cy=\"\(String(format: "%.1f", cy))\" r=\"\(String(format: "%.1f", 1.5 * cell))\" fill=\"#111318\"/>\n"
}

addCircularFinder(0, 0)
addCircularFinder(0, n - 7)
addCircularFinder(n - 7, 0)

// 圆润数据点阵（居中保留微信 icon 区域）
for r in 0..<n {
    for c in 0..<n {
        if isFinder(r, c) { continue }
        if Double(r) >= centerStart && Double(r) <= centerEnd &&
           Double(c) >= centerStart && Double(c) <= centerEnd {
            continue
        }
        if grid[minY + r][minX + c] {
            let cx = (Double(c + quiet) + 0.5) * cell
            let cy = (Double(r + quiet) + 0.5) * cell
            let radius = cell * 0.43
            svg += "    <circle cx=\"\(String(format: "%.1f", cx))\" cy=\"\(String(format: "%.1f", cy))\" r=\"\(String(format: "%.2f", radius))\"/>\n"
        }
    }
}

let logoRadius = Double(n) * 0.115 * cell
let centerXY = size / 2.0
let iconScale = (logoRadius * 1.28) / 24.0
let iconOffset = centerXY - 12.0 * iconScale

svg += """
  </g>
  <circle cx="\(String(format: "%.1f", centerXY))" cy="\(String(format: "%.1f", centerXY))" r="\(String(format: "%.1f", logoRadius + 5.5))" fill="#FFFFFF"/>
  <circle cx="\(String(format: "%.1f", centerXY))" cy="\(String(format: "%.1f", centerXY))" r="\(String(format: "%.1f", logoRadius))" fill="#07C160"/>
  <g transform="translate(\(String(format: "%.2f", iconOffset)), \(String(format: "%.2f", iconOffset))) scale(\(String(format: "%.4f", iconScale)))" fill="#FFFFFF">
    <path d="M8.691 2.188C3.891 2.188 0 5.476 0 9.53c0 2.212 1.17 4.203 3.002 5.55a.59.59 0 0 1 .213.665l-.39 1.48c-.019.07-.048.141-.048.213 0 .163.13.295.29.295a.326.326 0 0 0 .167-.054l1.903-1.114a.864.864 0 0 1 .717-.098 10.16 10.16 0 0 0 2.837.403c.276 0 .543-.027.811-.05-.857-2.578.157-4.972 1.932-6.446 1.703-1.415 3.882-1.98 5.853-1.838-.576-3.583-4.196-6.348-8.596-6.348zM5.785 5.991c.642 0 1.162.529 1.162 1.18a1.17 1.17 0 0 1-1.162 1.178A1.17 1.17 0 0 1 4.623 7.17c0-.651.52-1.18 1.162-1.18zm5.813 0c.642 0 1.162.529 1.162 1.18a1.17 1.17 0 0 1-1.162 1.178 1.17 1.17 0 0 1-1.162-1.178c0-.651.52-1.18 1.162-1.18zm5.34 2.867c-1.797-.052-3.746.512-5.28 1.786-1.72 1.428-2.687 3.72-1.78 6.22.942 2.453 3.666 4.229 6.884 4.229.826 0 1.622-.12 2.361-.336a.722.722 0 0 1 .598.082l1.584.926a.272.272 0 0 0 .14.047c.134 0 .24-.111.24-.247 0-.06-.023-.12-.038-.177l-.327-1.233a.582.582 0 0 1-.023-.156.49.49 0 0 1 .201-.398C23.024 18.48 24 16.82 24 14.98c0-3.21-2.931-5.837-6.656-6.088V8.89c-.135-.01-.27-.027-.407-.032zm-2.53 3.274c.535 0 .969.44.969.982a.976.976 0 0 1-.969.983.976.976 0 0 1-.969-.983c0-.542.434-.982.97-.982zm4.844 0c.535 0 .969.44.969.982a.976.976 0 0 1-.969.983.976.976 0 0 1-.969-.983c0-.542.434-.982.969-.982z"/>
  </g>
</svg>
"""

try svg.write(toFile: outputPath, atomically: true, encoding: .utf8)
print("[FigCN QR] 已生成圆形码眼矢量二维码: \(outputPath) (\(n)x\(n))")
